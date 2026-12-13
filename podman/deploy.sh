#!/usr/bin/env bash
# =============================================================================
# World Monitor — one-command local runner for Apple Silicon
#
#   ./deploy.sh          first run prompts for keys, writes .env, starts the app
#                        later runs just start it
#   ./deploy.sh -stop    stop the app (your data is kept)
#   ./deploy.sh -keys     add optional data-source keys you skipped the first time
#   ./deploy.sh -reset    re-enter all the keys from scratch
#   ./deploy.sh -setup    write .env only, without starting. With no terminal
#                         attached (the macOS app), required keys come from the
#                         environment and optional ones are skipped.
#
# Open http://localhost:3000 once it's up.
# =============================================================================
set -euo pipefail

# Always run from the folder this script lives in, so paths work no matter
# where it's called from.
cd "$(dirname "$0")"

COMPOSE_FILE="compose.local.yml"
ENV_FILE=".env"
URL="http://localhost:3000"

# ---- pretty output ----------------------------------------------------------
bold() { printf "\033[1m%s\033[0m\n" "$1"; }
info() { printf "  %s\n" "$1"; }
ok()   { printf "\033[32m✓\033[0m %s\n" "$1"; }
warn() { printf "\033[33m!\033[0m %s\n" "$1"; }

# ---- preflight: is podman here and running? ---------------------------------
require_podman() {
  if ! command -v podman >/dev/null 2>&1; then
    warn "Podman isn't installed."
    info "Install it with:  brew install podman podman-compose"
    exit 1
  fi
  # Is the Podman machine running? (macOS runs containers in a small Linux VM.)
  if ! podman info >/dev/null 2>&1; then
    warn "Podman's engine isn't running. Starting it..."
    podman machine start 2>/dev/null || {
      warn "Couldn't start automatically. Run these once, then try again:"
      info "  podman machine init      (first time only)"
      info "  podman machine start"
      exit 1
    }
    ok "Podman engine started."
  fi
}

# ---- pick whichever compose engine is installed -----------------------------
# `podman compose` shells out to an external provider. podman-compose and
# docker-compose both satisfy it — either works.
compose() {
  podman compose -f "$COMPOSE_FILE" "$@"
}

# ---- which upstream commit is each image built from? ------------------------
# Every image carries org.opencontainers.image.revision = the koala73/worldmonitor
# commit it was built from. Printing it is the only reliable way to see whether
# `latest`, `relay-latest` and `redis-rest-latest` actually moved together —
# the tag names never change, so a stale one is invisible otherwise.
REPO_IMG="quay.io/ryan_nix/worldmonitor"
show_versions() {
  local tag rev
  for tag in latest relay-latest redis-rest-latest; do
    rev="$(podman image inspect "${REPO_IMG}:${tag}" \
            --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null || true)"
    if [[ -n "$rev" ]]; then printf "  %-18s %s\n" "$tag" "${rev:0:12}"; else printf "  %-18s %s\n" "$tag" "not pulled yet"; fi
  done
}

# ---- prompt for a key, keeping any existing value ---------------------------
# Args: VAR_NAME  "human description"  required|optional
ask_key() {
  local var="$1" desc="$2" mode="$3" current="" val=""
  current="$(grep -E "^${var}=" "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)"
  if [[ -n "$current" ]]; then
    return 0   # already set, leave it
  fi
  if [[ ! -t 0 ]]; then
    # No terminal (the macOS app, or a script): take the value from the
    # environment if it's there, skip optional keys that aren't, and fail
    # clearly on a missing required one instead of hanging on `read`.
    val="${!var:-}"
    if [[ -z "$val" ]]; then
      [[ "$mode" == "optional" ]] && return 0
      warn "$var is required. Set it in the environment, or run ./deploy.sh in a terminal."
      exit 1
    fi
  else
    if [[ "$mode" == "optional" ]]; then
      printf "  %s (optional, press Enter to skip):\n  > " "$desc"
    else
      printf "  %s:\n  > " "$desc"
    fi
    read -r val
  fi
  if grep -qE "^${var}=" "$ENV_FILE"; then
    # Escape & | and \ for the sed replacement only; the plain append below
    # must write the key exactly as pasted.
    local esc
    esc="$(printf '%s' "$val" | sed 's/[&|\\]/\\&/g')"
    sed -i '' "s|^${var}=.*|${var}=${esc}|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$var" "$val" >> "$ENV_FILE"
  fi
}

# ---- build .env if it doesn't exist -----------------------------------------
setup_env() {
  if [[ -f "$ENV_FILE" ]] && grep -qE '^OPENROUTER_API_KEY=.+' "$ENV_FILE"; then
    ok "Keys already saved (.env). Delete it or run ./deploy.sh -reset to redo."
    return 0
  fi

  bold "First-time setup — let's save your keys."
  echo
  : > "$ENV_FILE"   # start fresh
  chmod 600 "$ENV_FILE"

  # Redis secrets + browser-session secrets: generated, never typed.
  {
    echo "REDIS_PASSWORD=$(openssl rand -hex 32)"
    echo "REDIS_TOKEN=$(openssl rand -hex 32)"
    echo "WM_SESSION_SECRET=$(openssl rand -hex 32)"
    echo "WORLDMONITOR_VALID_KEYS=wm_$(openssl rand -hex 24)"
    echo "RELAY_SHARED_SECRET=$(openssl rand -hex 32)"
    echo "WORLDMONITOR_SEED_REFRESH_KEY=$(openssl rand -hex 32)"
    echo "INTEL_HISTORY_SECRET=$(openssl rand -hex 32)"
  } >> "$ENV_FILE"
  ok "Generated the internal cache + session secrets (you don't need to know them)."
  echo

  info "Paste each key and press Enter. Paste each one when prompted."
  echo
  ask_key OPENROUTER_API_KEY "OpenRouter key (for the AI briefs)"  required
  ask_key UCDP_ACCESS_TOKEN  "UCDP token (armed-conflict data)"    optional
  ask_key AISSTREAM_API_KEY  "AISStream key (live ships)"          optional
  ask_key ACLED_EMAIL        "ACLED email"                         optional
  ask_key ACLED_PASSWORD     "ACLED password"                      optional
  ask_key FINNHUB_API_KEY    "Finnhub key (market data)"           optional
  ask_key FRED_API_KEY       "FRED key (economic data)"            optional
  ask_key GROQ_API_KEY       "Groq key (fast inference)"           optional
  ask_key WINDY_API_KEY      "Windy key (live webcams, free tier)" optional
  ask_key DTM_API_KEY        "IOM DTM key (displacement data)"     optional
  ask_key CLOUDFLARE_API_TOKEN "Cloudflare Radar token (internet outages; Account > Radar > Read)" optional
  echo
  ok "Saved to .env"
}

# ---- top up an existing .env with anything a newer revision needs -----------
# setup_env returns early once OPENROUTER_API_KEY is saved, so secrets and
# prompts added after first install would never land. This runs on every
# start/update: generated secrets are filled in silently; new optional keys
# are only prompted for by ./deploy.sh -keys.
ensure_generated() {   # ensure_generated VAR VALUE
  grep -qE "^$1=..*" "$ENV_FILE" 2>/dev/null && return 0
  grep -vE "^$1=" "$ENV_FILE" > "$ENV_FILE.tmp" 2>/dev/null || true
  mv "$ENV_FILE.tmp" "$ENV_FILE"
  printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"
  info "Generated $1 (new in this revision)"
}
envget() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2-; }
topup_env() {
  [[ -f "$ENV_FILE" ]] || return 0
  ensure_generated WORLDMONITOR_SEED_REFRESH_KEY "$(openssl rand -hex 32)"
  # The self-hosted intel-history archive's shared secret.
  ensure_generated INTEL_HISTORY_SECRET "$(openssl rand -hex 32)"
  # OpenClaw (the Ask panel): its gateway token, and its own World Monitor key,
  # which joins WORLDMONITOR_VALID_KEYS so it can be revoked on its own.
  ensure_generated OPENCLAW_GATEWAY_TOKEN "$(openssl rand -hex 32)"
  ensure_generated OPENCLAW_MCP_KEY_WORLDMONITOR "wm_$(openssl rand -hex 24)"
  local mcp valid
  mcp="$(envget OPENCLAW_MCP_KEY_WORLDMONITOR)"
  valid="$(envget WORLDMONITOR_VALID_KEYS)"
  case ",$valid," in
    *",$mcp,"*) ;;
    *) grep -vE '^WORLDMONITOR_VALID_KEYS=' "$ENV_FILE" > "$ENV_FILE.tmp" || true
       mv "$ENV_FILE.tmp" "$ENV_FILE"
       printf 'WORLDMONITOR_VALID_KEYS=%s\n' "${valid:+$valid,}$mcp" >> "$ENV_FILE"
       chmod 600 "$ENV_FILE"
       info "Added OpenClaw's key to WORLDMONITOR_VALID_KEYS" ;;
  esac
  write_openclaw_env
}

# openclaw.env for the openclaw service, rebuilt from .env on every start so
# it can't drift. The model is OpenRouter on the same key as the dashboard;
# put OPENCLAW_OPENAI_BASE_URL / _MODEL / _API_KEY in .env to use another
# OpenAI-compatible endpoint. The MCP allowlist is shared with the NUC kit.
write_openclaw_env() {
  local spec="../nuc/openclaw/mcp-servers.json" out="openclaw.env"
  [[ -f "$spec" ]] || { warn "missing $spec — the Ask panel will have no World Monitor tools"; return 0; }
  ( umask 077
    {
      echo "# Generated by deploy.sh from .env — edit .env, not this file."
      echo "OPENCLAW_GATEWAY_TOKEN=$(envget OPENCLAW_GATEWAY_TOKEN)"
      echo "OPENCLAW_MCP_KEY_WORLDMONITOR=$(envget OPENCLAW_MCP_KEY_WORLDMONITOR)"
      echo "OPENCLAW_OPENAI_BASE_URL=$(envget OPENCLAW_OPENAI_BASE_URL | grep . || echo https://openrouter.ai/api/v1)"
      echo "OPENCLAW_OPENAI_MODEL=$(envget OPENCLAW_OPENAI_MODEL | grep . || echo anthropic/claude-haiku-5.5)"
      echo "OPENCLAW_OPENAI_API_KEY=$(envget OPENCLAW_OPENAI_API_KEY | grep . || envget OPENROUTER_API_KEY)"
      # One line of JSON; the allowlist holds no spaces inside strings.
      echo "OPENCLAW_MCP_SERVERS=$(tr -d '\n' < "$spec" | tr -s ' ')"
    } > "$out.tmp" && mv "$out.tmp" "$out" )
}

do_keys() {
  require_podman
  [[ -f "$ENV_FILE" ]] || { warn "No .env yet — run ./deploy.sh first."; exit 1; }
  bold "Optional data-source keys (press Enter to leave any blank)"
  info "Keys already saved are skipped. Delete the line from .env to re-enter one."
  echo
  ask_key UCDP_ACCESS_TOKEN  "UCDP token (armed-conflict data)"    optional
  ask_key AISSTREAM_API_KEY  "AISStream key (live ships)"          optional
  ask_key ACLED_EMAIL        "ACLED email (OAuth login — the old-style API key no longer works)" optional
  ask_key ACLED_PASSWORD     "ACLED password"                      optional
  ask_key FINNHUB_API_KEY    "Finnhub key (market data)"           optional
  ask_key FRED_API_KEY       "FRED key (economic data)"            optional
  ask_key GROQ_API_KEY       "Groq key (fast inference)"           optional
  ask_key WINDY_API_KEY      "Windy key (live webcams, free tier)" optional
  ask_key DTM_API_KEY        "IOM DTM key (displacement data)"     optional
  ask_key CLOUDFLARE_API_TOKEN "Cloudflare Radar token (internet outages; Account > Radar > Read)" optional
  echo
  ok "Saved. Apply with:  ./deploy.sh -update   (containers are recreated with the new env)"
}

# ---- commands ---------------------------------------------------------------
do_start() {
  require_podman
  setup_env
  topup_env
  echo
  bold "Starting World Monitor..."
  info "First run downloads the containers — a few minutes. Then it's cached."
  compose up -d
  echo
  ok "Up. Open:  $URL"
  info "It fills in over 2–3 minutes as the data feeds catch up."
  info "Stop it later with:  ./deploy.sh -stop"
}

do_stop() {
  require_podman
  bold "Stopping World Monitor..."
  compose down
  ok "Stopped. Your data is kept. Start again with:  ./deploy.sh"
}

do_reset() {
  warn "This clears your saved keys and asks for them again."
  printf "  Continue? [y/N] "
  read -r yn
  case "$yn" in
    [Yy]*) rm -f "$ENV_FILE"; ok "Cleared. Run ./deploy.sh to set up again." ;;
    *)     info "Left everything as-is." ;;
  esac
}

do_update() {
  require_podman
  topup_env
  bold "Checking for a newer World Monitor build..."
  info "Before:"; show_versions
  info "Pulling the latest images from Quay (this is where nightly builds land)."
  # NOT `compose pull`: the docker-compose provider honours pull_policy: missing
  # and reports "Skipped — image is already present locally" for any tag that
  # exists on this machine, so a moved `latest` was never re-fetched (seen
  # 2026-09-27: relay-latest and redis-rest-latest stayed weeks stale while
  # `-update` reported success). `podman pull` always compares digests.
  local img
  for img in $(grep -E '^\s*image:' "$COMPOSE_FILE" | awk '{print $2}' | tr -d '"' | sort -u); do
    podman pull -q "$img" >/dev/null && ok "pulled $img" || warn "could not pull $img (keeping the local copy)"
  done
  echo
  bold "Restarting onto the updated images..."
  compose up -d
  # Retire the layers the pull just replaced. Nothing deleted this way is in
  # use (the new containers are up), so there is no rollback cost; without it
  # ~1.4 GB of superseded layers accumulate per update until the Podman
  # machine's disk is full and pulls fail with "no space left on device"
  # (2026-11-20, after ~50 nightly updates).
  local pruned
  pruned="$(podman image prune -f 2>/dev/null | wc -l | tr -d ' ')"
  [ "${pruned:-0}" -gt 0 ] && info "Pruned $pruned superseded image layer(s)"
  # One-time cleanup after the 2026-11-28 rename (worldmonitor-openshift ->
  # worldmonitor): the old images are still TAGGED, so prune leaves them.
  # rmi refuses anything a container still uses, so this is safe to run always.
  local old
  old="$(podman images --format '{{.Repository}}:{{.Tag}}' | grep '^quay.io/ryan_nix/worldmonitor-openshift:' || true)"
  if [ -n "$old" ]; then
    # shellcheck disable=SC2086
    podman rmi $old >/dev/null 2>&1 && info "Removed images from the old worldmonitor-openshift repo"
  fi
  echo
  info "After:"; show_versions
  ok "Updated and running.  $URL"
  info "Seeder-fed panels refresh on the next hourly pass (or restart 'seeders' to run one now)."
  info "If something looks off after an update, the project is young and still"
  info "settling — you can keep running the version you had; updates are only"
  info "pulled when you run ./deploy.sh -update."
}

do_version() {
  require_podman
  bold "Image versions (upstream commit each was built from)"
  show_versions
  local a r
  a="$(podman image inspect "${REPO_IMG}:latest" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null || true)"
  r="$(podman image inspect "${REPO_IMG}:relay-latest" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null || true)"
  if [[ -n "$a" && -n "$r" && "$a" != "$r" ]]; then
    warn "app and relay images are from different upstream commits — run ./deploy.sh -update"
  fi
}

# ---- dispatch ---------------------------------------------------------------
case "${1:-}" in
  ""|-start|start)   do_start   ;;
  -stop|stop)        do_stop    ;;
  -update|update)    do_update  ;;
  -version|version)  do_version ;;
  -reset|reset)      do_reset   ;;
  -keys|keys)        do_keys    ;;
  -setup|setup)      setup_env; topup_env ;;
  -h|--help|help)
    bold "World Monitor"
    info "./deploy.sh          start it (prompts for keys the first time)"
    info "./deploy.sh -update  pull the latest build, then restart"
    info "./deploy.sh -version show which upstream commit each image is built from"
    info "./deploy.sh -stop    stop it"
    info "./deploy.sh -keys    add optional data-source keys you skipped (ACLED, Windy, DTM…)"
    info "./deploy.sh -reset   re-enter your keys"
    ;;
  *)
    warn "Don't know '$1'."
    info "Try:  ./deploy.sh   or   ./deploy.sh -update   or   ./deploy.sh -stop"
    exit 1 ;;
esac
