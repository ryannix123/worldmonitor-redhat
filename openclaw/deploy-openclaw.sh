#!/usr/bin/env bash
# =============================================================================
# Deploy OpenClaw next to World Monitor on OpenShift, wired for the dashboard's
# "Ask" button.
# =============================================================================
# Uses the OpenClaw-on-OpenShift Ansible playbook
# (github.com/ryannix123/openclaw-on-openshift) unchanged, with variables built
# from what World Monitor's ./deploy.sh already put in the cluster:
#
#   model    OpenRouter (the OPENROUTER_API_KEY in Secret worldmonitor-apikeys),
#            anthropic/claude-haiku-5.5 by default (OPENCLAW_MODEL=… to change)
#   tools    World Monitor's MCP server at http://worldmonitor:8080/api/mcp,
#            authenticated with WORLDMONITOR_MCP_KEY (Secret worldmonitor-relay),
#            read-only allowlist shared with the NUC kit (nuc/openclaw/mcp-servers.json)
#   Ask API  openclaw_http_chat_completions: the dashboard's nginx calls
#            POST /v1/chat/completions with the gateway token, which the
#            playbook stores in Secret openclaw-credentials. World Monitor's
#            Deployment reads that Secret (optional), so the dashboard is
#            restarted at the end to pick the token up and show the button.
#
# Usage (from the repo root, logged in to the same project as World Monitor):
#   ./openclaw/deploy-openclaw.sh            deploy or update
#   ./openclaw/deploy-openclaw.sh -d         remove OpenClaw (keeps its PVCs)
#
# Needs: oc, ansible-playbook, the kubernetes.core collection and the Python
# kubernetes package (the playbook's own prerequisites), and git.
# OPENCLAW_REPO=/path/to/openclaw-on-openshift uses an existing clone;
# otherwise it is cloned into .cache/openclaw-on-openshift.
# =============================================================================
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
MODEL="${OPENCLAW_MODEL:-anthropic/claude-haiku-5.5}"
STATE=present
[ "${1:-}" = "-d" ] && STATE=absent

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

command -v oc >/dev/null || die "oc not found"
command -v ansible-playbook >/dev/null || die "ansible-playbook not found (pip install ansible-core)"
oc whoami >/dev/null 2>&1 || die "not logged in — run oc login first"
NS="$(oc project -q)"
ansible-galaxy collection list kubernetes.core >/dev/null 2>&1 \
  || die "missing Ansible collection: ansible-galaxy collection install kubernetes.core"
python3 -c 'import kubernetes' 2>/dev/null \
  || info "note: the playbook needs the Python 'kubernetes' package for the Python Ansible runs with (pip install kubernetes)"

# --- the playbook ---------------------------------------------------------------
if [ -n "${OPENCLAW_REPO:-}" ]; then
  PB_DIR="$OPENCLAW_REPO"
else
  PB_DIR="$ROOT/.cache/openclaw-on-openshift"
  if [ -d "$PB_DIR/.git" ]; then
    git -C "$PB_DIR" pull -q --ff-only || info "could not update $PB_DIR; using it as is"
  else
    mkdir -p "$ROOT/.cache"
    git clone -q --depth 1 https://github.com/ryannix123/openclaw-on-openshift "$PB_DIR"
  fi
fi
[ -f "$PB_DIR/openclaw-on-ocp.yml" ] || die "no openclaw-on-ocp.yml in $PB_DIR"
grep -q openclaw_http_chat_completions "$PB_DIR/vars/openclaw.yml" \
  || die "$PB_DIR predates openclaw_http_chat_completions — update the clone"

if [ "$STATE" = absent ]; then
  info "Removing OpenClaw from $NS (PVCs kept)"
  ansible-playbook "$PB_DIR/openclaw-on-ocp.yml" -e state=absent -e "openclaw_namespace=$NS"
  oc rollout restart deployment/worldmonitor >/dev/null && info "restarted the dashboard: the Ask button goes away"
  exit 0
fi

# --- values from World Monitor's Secrets ----------------------------------------
hash() { if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi; }
secret() { oc get secret "$1" -o jsonpath="{.data.$2}" 2>/dev/null | base64 -d 2>/dev/null || true; }
OR_KEY="$(secret worldmonitor-apikeys OPENROUTER_API_KEY)"
MCP_KEY="$(secret worldmonitor-relay WORLDMONITOR_MCP_KEY)"
[ -n "$OR_KEY" ]  || die "no OPENROUTER_API_KEY in Secret worldmonitor-apikeys — add it with ./deploy.sh -E OPENROUTER_API_KEY"
[ -n "$MCP_KEY" ] || die "no WORLDMONITOR_MCP_KEY in Secret worldmonitor-relay — re-run ./deploy.sh (current version) first"
# Keep the gateway token across runs. Without one, the playbook makes a new
# token on every run and writes it to the Secret, but OpenClaw only restarts
# when its Deployment changes, so a run that changes nothing else left OpenClaw
# on the old token while the dashboard (restarted below) took the new one:
# Ask answered 401.
GW_TOKEN="$(secret openclaw-credentials OPENCLAW_GATEWAY_TOKEN)"

# Variables as JSON (valid YAML) in a private temp file, so keys never appear
# on a command line or in the process list.
VARS="$(mktemp)"; chmod 600 "$VARS"
trap 'rm -f "$VARS"' EXIT
NS="$NS" MODEL="$MODEL" OR_KEY="$OR_KEY" MCP_KEY="$MCP_KEY" GW_TOKEN="$GW_TOKEN" \
python3 - "$ROOT/nuc/openclaw/mcp-servers.json" "$VARS" <<'PY'
import json, os, sys
spec = json.load(open(sys.argv[1]))["worldmonitor"]
v = {
    "openclaw_namespace": os.environ["NS"],
    # The playbook always loads a cloud provider as a fallback; OpenRouter's
    # OpenAI-compatible API is the primary model via the openai_* trio.
    "ai_provider": "openai",
    "ai_api_key": os.environ["OR_KEY"],
    "openai_base_url": "https://openrouter.ai/api/v1",
    "openai_model": os.environ["MODEL"],
    "openai_api_key": os.environ["OR_KEY"],
    # Nobody opens the Control UI for this; the dashboard uses the HTTP API.
    "skip_pairing": True,
    # No "what would you like to call me?" first-run ritual: Ask is an
    # analyst, and a new Sandbox (new workspace volume) started it over.
    # Needs openclaw-on-openshift with openclaw_skip_bootstrap (older clones
    # ignore it).
    "openclaw_skip_bootstrap": True,
    "openclaw_http_chat_completions": True,
    # The image trusts every private range as a proxy by default (for the
    # OpenShift router in front of the Control UI). The dashboard pod is in
    # those ranges too, so OpenClaw took it for a proxy with no client to
    # attribute and answered 403 proxy_attribution_required. Trust loopback
    # only: the dashboard is then a direct client (its nginx strips forwarded
    # headers), and the Route can no longer reach gateway-authenticated pages —
    # use `oc port-forward deploy/openclaw 18789` for the Control UI.
    "openclaw_trusted_proxies": ["127.0.0.1/32", "::1/128"],
    # Ask only needs World Monitor's data tools: no shell, files, browser or
    # gateway maintenance for an agent anyone who can open the wall can talk
    # to. Also keeps each prompt small (it carried 157 tool definitions).
    "openclaw_tools_profile": "minimal",
    "openclaw_tools_also_allow": ["bundle-mcp"],
    "openclaw_tools_deny": ["gateway"],
    "openclaw_mcp_servers": {
        "worldmonitor": {
            "url": "http://worldmonitor:8080/api/mcp",
            "transport": spec.get("transport", "streamable-http"),
            "header_name": spec.get("headerName", "X-WorldMonitor-Key"),
            "api_key": os.environ["MCP_KEY"],
            "tool_include": spec["toolInclude"],
            "request_timeout_ms": spec.get("requestTimeoutMs", 30000),
            # Generous: a dashboard pod that is (re)starting can take well over
            # the 5 s default to answer MCP initialize, and OpenClaw then marks
            # the server unavailable.
            "connection_timeout_ms": spec.get("connectionTimeoutMs", 30000),
        }
    },
}
if os.environ.get("GW_TOKEN"):
    v["openclaw_gateway_token"] = os.environ["GW_TOKEN"]
with open(sys.argv[2], "w") as f:
    json.dump(v, f)
PY

info "Deploying OpenClaw into $NS (model $MODEL via OpenRouter)"
( cd "$PB_DIR" && ansible-playbook openclaw-on-ocp.yml -e "@$VARS" )

info "Waiting for OpenClaw to be ready"
oc rollout status deployment/openclaw --timeout=300s
# Belt and braces: if OpenClaw's running token differs from the Secret (an
# install from before the token was kept), restart it so both sides agree.
want="$(secret openclaw-credentials OPENCLAW_GATEWAY_TOKEN | hash | cut -c1-16)"
have="$(oc exec deployment/openclaw -c openclaw-gateway -- sh -c 'printf %s "$OPENCLAW_GATEWAY_TOKEN"' 2>/dev/null | hash | cut -c1-16)"
if [ "$want" != "$have" ]; then
  info "OpenClaw is on an older gateway token; restarting it"
  oc rollout restart deployment/openclaw >/dev/null
  oc rollout status deployment/openclaw --timeout=300s
fi
info "Restarting the dashboard so it picks up the gateway token"
oc rollout restart deployment/worldmonitor >/dev/null
oc rollout status deployment/worldmonitor --timeout=300s
info "Done. Reload the dashboard: the Ask button is in the bottom-right corner (Ctrl-/)."
