#!/bin/bash
# =============================================================================
# World Monitor — container entrypoint (supervisord replacement)
# =============================================================================
# Upstream runs supervisord to manage two processes. This does the same job in
# shell, dropping the Python runtime and its dependency tree from the image.
#
# Process model:
#   PID 1  = this script, then exec'd into nginx (foreground)
#   child  = node local-api-server.mjs, bound to 127.0.0.1:$LOCAL_API_PORT
#
# Why nginx gets to be PID 1: it owns the listening socket on 8080. If nginx
# dies the container is useless, so its exit should be the container's exit.
# The sidecar is watched and its death is fatal too (see below) — the pod
# restarts, which is the OpenShift-native supervisor.
#
# Preserved from upstream's entrypoint.sh:
#   - /run/secrets → env bridge
#   - per-start random LOCAL_API_TOKEN
#   - render of /tmp/nginx-realip.conf (WM_TRUSTED_PROXY_CIDRS)
#   - envsubst of nginx.conf.template
#   - WM_SESSION_SECRET length check (warn-only here; see below)
#
# That random-token-per-start is a genuinely good design: nginx injects it on
# the private 127.0.0.1 hop to the sidecar, and it never outlives the process.
# Keeping both processes in one container is what allows it to stay ephemeral.
# =============================================================================
set -euo pipefail

log() { printf '[entrypoint] %s\n' "$*" >&2; }

# --- Docker secrets → env bridge --------------------------------------------
# Kept for docker-compose parity. On OpenShift, Secrets arrive as env vars or
# mounted files and this loop simply finds nothing.
#
# Podman on a subscription-registered host (RHEL, or a registered Fedora /
# podman-machine VM) auto-mounts the RHSM bundle into EVERY container as
# /run/secrets/redhat.repo, /run/secrets/rhsm/ and /run/secrets/etc-pki-
# entitlement/ (see containers-mounts.conf(5)). That is what lets `dnf` work
# inside UBI containers; it is not a secret for us. On 2026-11-24 the app
# container died on `export "redhat.repo=..."` because the name check below
# was a glob, not a regex: in a shell `case`, `[A-Za-z0-9_]*` matches ANY
# suffix, dots included. The check is now a real identifier test.
if [ -d /run/secrets ]; then
  for secret_file in /run/secrets/*; do
    [ -f "$secret_file" ] || continue
    key="$(basename "$secret_file")"
    case "$key" in
      redhat.repo|rhsm|etc-pki-entitlement) continue ;;   # RHSM auto-mounts, by name
      ''|[0-9]*|*[!A-Za-z0-9_]*) continue ;;              # not a valid env var name
    esac
    value="$(tr -d '\n' < "$secret_file")"
    export "$key=$value"
  done
fi

# --- Sidecar token ----------------------------------------------------------
export LOCAL_API_PORT="${LOCAL_API_PORT:-46123}"
if [ -z "${LOCAL_API_TOKEN:-}" ]; then
  LOCAL_API_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")"
  export LOCAL_API_TOKEN
fi

# --- Session secret ---------------------------------------------------------
# Upstream's entrypoint runs docker/validate-session-secret.mjs and exits 1 if
# WM_SESSION_SECRET is shorter than 32 chars. We WARN instead of failing so an
# existing deployment that predates the variable keeps running; set it (32+
# random chars) in the OpenShift Secret / compose .env, then feel free to make
# this fatal to match upstream.
# (`${VAR:-}` first: under `set -u`, ${#VAR} on an unset variable is fatal.)
_wm_session_secret="${WM_SESSION_SECRET:-}"
if [ "${#_wm_session_secret}" -lt 32 ]; then
  log "WARN: WM_SESSION_SECRET is unset or shorter than 32 chars — upstream requires it; set it in your Secret/.env"
fi
unset _wm_session_secret

# --- nginx real-IP include --------------------------------------------------
# nginx.conf `include`s /tmp/nginx-realip.conf (upstream change, ~Sep 2026).
# Upstream's entrypoint renders it from WM_TRUSTED_PROXY_CIDRS: set_real_ip_from
# + real_ip_header X-Forwarded-For when set, a comment-only file when unset.
# On OpenShift, set WM_TRUSTED_PROXY_CIDRS to the router/pod network so per-IP
# rate limits see the real client rather than the router. Must run before
# nginx starts; the file is written to /tmp, which is already writable.
node /app/render-nginx-realip.mjs

# --- "Ask" overlay → OpenClaw ------------------------------------------------
# nginx.conf includes two files rendered here (see containers/wm-ask/):
#   /tmp/nginx-ask-http.conf    rate-limit zone (http level)
#   /tmp/nginx-ask-server.conf  the /ask/ routes (server level)
# Wired up only when both are set:
#   WM_ASK_UPSTREAM  OpenClaw gateway base URL, e.g. http://openclaw:18789
#   WM_ASK_TOKEN     its gateway token. OpenClaw treats it as full operator
#                    access, so nginx adds it here and the browser never sees it;
#                    only POST /v1/chat/completions is reachable through /ask/.
#   WM_ASK_RATE      optional, nginx rate (default 6r/m), shared by all callers
#                    on a kiosk (they all come from one address)
# Otherwise /ask/ answers 404 and the page shows no Ask button.
ASK_HTTP=/tmp/nginx-ask-http.conf
ASK_SERVER=/tmp/nginx-ask-server.conf
: > "$ASK_HTTP"
printf '%s\n' 'location ^~ /ask/ { return 404; }' > "$ASK_SERVER"
if [ -n "${WM_ASK_UPSTREAM:-}" ] && [ -n "${WM_ASK_TOKEN:-}" ]; then
  # Both values land in nginx.conf, so accept only plain shapes.
  if ! printf '%s' "$WM_ASK_UPSTREAM" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]+)?$'; then
    log "WM_ASK_UPSTREAM is not a bare http(s)://host[:port] URL; Ask overlay disabled"
  elif ! printf '%s' "$WM_ASK_TOKEN" | grep -Eq '^[A-Za-z0-9._~+/=-]{16,}$'; then
    log "WM_ASK_TOKEN has unexpected characters; Ask overlay disabled"
  elif ! printf '%s' "${WM_ASK_RATE:-6r/m}" | grep -Eq '^[0-9]+r/[sm]$'; then
    log "WM_ASK_RATE must look like 6r/m; Ask overlay disabled"
  else
    # Resolve the upstream per request (it may start after us, or move), with
    # the container's own DNS server; IPv6 servers need brackets for nginx.
    NS="$(awk '/^nameserver/{print $2; exit}' /etc/resolv.conf)"
    case "$NS" in *:*) NS="[$NS]" ;; esac
    # nginx's resolver ignores resolv.conf's search list, so a short service
    # name ("openclaw") would never resolve. Qualify it with the first search
    # domain: <ns>.svc.cluster.local on OpenShift, dns.podman under Podman.
    ASK_URL="$WM_ASK_UPSTREAM"
    ASK_HOST="${ASK_URL#*://}"; ASK_HOST="${ASK_HOST%%:*}"
    case "$ASK_HOST" in
      *.*) ;;
      *) DOM="$(awk '/^search/{print $2; exit}' /etc/resolv.conf)"
         if [ -n "$DOM" ]; then
           ASK_URL="${ASK_URL%%://*}://${ASK_HOST}.${DOM}${ASK_URL#*://${ASK_HOST}}"
         fi ;;
    esac
    printf 'limit_req_zone $server_port zone=wm_ask:1m rate=%s;\n' "${WM_ASK_RATE:-6r/m}" > "$ASK_HTTP"
    cat > "$ASK_SERVER" <<ASKCONF
location = /ask/health {
  add_header Cache-Control "no-store" always;
  return 204;
}
location = /ask/v1/chat/completions {
  limit_except POST { deny all; }
  limit_req zone=wm_ask burst=3 nodelay;
  limit_req_status 429;
  client_max_body_size 32k;
  resolver ${NS:-127.0.0.11} valid=30s;
  set \$wm_ask_upstream ${ASK_URL};
  proxy_pass \$wm_ask_upstream/v1/chat/completions;
  proxy_http_version 1.1;
  proxy_set_header Authorization "Bearer ${WM_ASK_TOKEN}";
  proxy_set_header Cookie "";
  proxy_set_header Origin "";
  # Present the dashboard as OpenClaw's direct client. OpenClaw refuses
  # forwarded-client headers from a proxy it doesn't trust (403
  # proxy_attribution_required), and the router's and the browser's copies
  # would otherwise pass straight through. nginx has already done the
  # per-caller work (rate limit); OpenClaw needs no client address.
  proxy_set_header X-Forwarded-For "";
  proxy_set_header X-Forwarded-Host "";
  proxy_set_header X-Forwarded-Proto "";
  proxy_set_header X-Forwarded-Port "";
  proxy_set_header X-Forwarded-Server "";
  proxy_set_header X-Real-IP "";
  proxy_set_header Forwarded "";
  proxy_set_header Via "";
  # Stream tokens as they arrive (SSE).
  proxy_buffering off;
  proxy_cache off;
  proxy_read_timeout 300s;
  proxy_send_timeout 60s;
  add_header X-Accel-Buffering "no" always;
  add_header Cache-Control "no-store" always;
}
location ^~ /ask/ { return 404; }
ASKCONF
    log "Ask overlay: /ask/ -> ${ASK_URL} (rate ${WM_ASK_RATE:-6r/m})"
  fi
fi

# --- nginx config -----------------------------------------------------------
# Only these two are substituted. A bare `envsubst` with no argument would
# expand every $var in the file and destroy nginx's own $remote_addr,
# $proxy_add_x_forwarded_for, $uri and friends.
envsubst '$LOCAL_API_PORT $LOCAL_API_TOKEN' \
  < /etc/nginx/nginx.conf.template \
  > /tmp/nginx.conf

# --- Start the sidecar ------------------------------------------------------
log "starting sidecar on 127.0.0.1:${LOCAL_API_PORT}"
# --require the SRH compatibility shim: the sidecar's Redis reads use a
# path-style GET that SRH does not implement (see Containerfile.ubi10).
node --require /app/srh-compat-shim.cjs /app/local-api-server.mjs &
SIDECAR_PID=$!

# Fail fast rather than letting nginx serve 502s for the pod's whole lifetime.
for _ in $(seq 1 50); do
  kill -0 "$SIDECAR_PID" 2>/dev/null || { log "sidecar exited during startup"; exit 1; }
  if node -e "
    require('node:net').connect(${LOCAL_API_PORT}, '127.0.0.1')
      .on('connect', () => process.exit(0))
      .on('error', () => process.exit(1));
  " 2>/dev/null; then
    log "sidecar is listening"
    break
  fi
  sleep 0.2
done

# --- Supervise --------------------------------------------------------------
# The shell stays PID 1 rather than exec'ing into nginx.
#
# `exec nginx` was the obvious first design and it is wrong: exec REPLACES the
# shell, discarding the trap with it, so SIGTERM reaches nginx but never the
# sidecar. The sidecar is then orphaned and only dies at the end of the grace
# period via SIGKILL — every `oc delete pod` costs 30 seconds and an unclean
# shutdown. Verified experimentally, not assumed.
#
# Staying PID 1 costs one extra process and buys correct signal forwarding
# plus reaping of both children.
log "starting nginx on :8080"
nginx -c /tmp/nginx.conf -g 'daemon off;' &
NGINX_PID=$!

shutdown() {
  log "shutting down"
  kill -TERM "$NGINX_PID"   2>/dev/null || true
  kill -TERM "$SIDECAR_PID" 2>/dev/null || true
  # Bounded wait so a wedged child cannot outlast the pod grace period.
  for _ in $(seq 1 100); do
    kill -0 "$NGINX_PID" 2>/dev/null || kill -0 "$SIDECAR_PID" 2>/dev/null || return 0
    sleep 0.1
  done
  kill -KILL "$NGINX_PID"   2>/dev/null || true
  kill -KILL "$SIDECAR_PID" 2>/dev/null || true
}
trap 'shutdown; exit 0' TERM INT

# Wait for EITHER child. `wait -n` returns on the first to exit, so whichever
# process dies takes the container down and the pod restarts — which is the
# behavior supervisord was configured to provide, minus supervisord.
#
# `wait -n` is interrupted by a trapped signal, so the loop re-waits until a
# child actually exits or the trap calls exit.
while :; do
  if wait -n "$NGINX_PID" "$SIDECAR_PID"; then
    STATUS=0
  else
    STATUS=$?
  fi
  # 128+N means a signal interrupted the wait, not a child exiting.
  if [ "$STATUS" -gt 128 ]; then
    kill -0 "$NGINX_PID" 2>/dev/null && kill -0 "$SIDECAR_PID" 2>/dev/null && continue
  fi
  break
done

kill -0 "$NGINX_PID"   2>/dev/null || log "nginx exited (status ${STATUS})"
kill -0 "$SIDECAR_PID" 2>/dev/null || log "sidecar exited (status ${STATUS})"
shutdown
exit "${STATUS}"
