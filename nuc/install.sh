#!/bin/bash
# =============================================================================
# World Monitor appliance installer — Fedora + rootless Podman + Quadlet
# =============================================================================
# Run ONCE, as root, from this directory, on a fresh Fedora box:
#
#   sudo ./install.sh                     # prompts for the OpenRouter key + optional keys
#   sudo ./install.sh --env /path/.env    # reuse an existing podman/.env
#   sudo ./install.sh --with-openclaw     # also install the "ask the wall" agent (off by default)
#
# What it sets up:
#   * an unprivileged service user `wm` (rootless containers, no root daemon)
#   * the five World Monitor containers as systemd user units (Quadlet),
#     started at boot with no login required (loginctl linger)
#   * optionally (--with-openclaw) the OpenClaw agent: hourly SITREP from the
#     MCP server, and a chat tab on the wall once OPENCLAW_UI=1 in openclaw.env
#   * podman-auto-update: nightly pull of new images with automatic rollback
#     if an updated container fails its healthcheck
#   * dnf-automatic for OS security updates + a weekly reboot window
#   * firewall: port 3000/tcp (dashboard) + mDNS (so http://wm-armory.local works)
#
# Re-running is safe: every step is idempotent.
# =============================================================================
set -euo pipefail

WM_USER=wm
HOSTNAME_NEW=wm-armory
TZ_NEW=America/Indiana/Indianapolis
ENV_SRC=""
WITH_OPENCLAW=0
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

log()  { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mWARN\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mERROR\033[0m %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --env) ENV_SRC="$2"; shift 2 ;;
    --user) WM_USER="$2"; shift 2 ;;
    --hostname) HOSTNAME_NEW="$2"; shift 2 ;;
    --tz) TZ_NEW="$2"; shift 2 ;;
    --with-openclaw) WITH_OPENCLAW=1; shift ;;
    --no-openclaw) WITH_OPENCLAW=0; shift ;;   # the default; kept for old notes
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) die "unknown flag: $1" ;;
  esac
done

[ "$(id -u)" = 0 ] || die "run as root (sudo ./install.sh)"
grep -qi fedora /etc/os-release || die "this installer targets Fedora"
for f in quadlet/worldmonitor.container quadlet/redis.container seed-loop.sh env.example \
         quadlet/openclaw.container openclaw/mcp-servers.json openclaw/openclaw.env.example \
         openclaw/register-automations.sh openclaw/wm-hourly-sitrep.txt systemd/openclaw-automations.service \
         systemd/podman-auto-update.timer.override.conf systemd/wm-weekly-reboot.timer \
         systemd/wm-image-prune.service systemd/wm-image-prune.timer; do
  [ -f "$HERE/$f" ] || die "missing $f — run from the nuc/ directory"
done

# ---- 1. packages ------------------------------------------------------------
log "Installing packages"
dnf install -y -q podman openssl curl avahi >/dev/null
# dnf5 (Fedora 41+) ships the automatic plugin under a new name; older is dnf-automatic.
dnf install -y -q dnf5-plugin-automatic >/dev/null 2>&1 || dnf install -y -q dnf-automatic >/dev/null
PODMAN_VER="$(podman --version | awk '{print $3}')"
[ "${PODMAN_VER%%.*}" -ge 5 ] || warn "podman $PODMAN_VER — Quadlet Notify=healthy needs >= 4.9; Fedora 40+ is fine"

# ---- 2. host identity -------------------------------------------------------
log "Hostname → $HOSTNAME_NEW, timezone → $TZ_NEW"
hostnamectl set-hostname "$HOSTNAME_NEW"
timedatectl set-timezone "$TZ_NEW"
systemctl enable --now avahi-daemon >/dev/null 2>&1 || true

# Redis forks for its background save; without overcommit that fork can fail
# (and Redis warns at every start). Host-wide, so it is set here, not in Quadlet.
echo 'vm.overcommit_memory = 1' > /etc/sysctl.d/90-worldmonitor-redis.conf
sysctl -q -p /etc/sysctl.d/90-worldmonitor-redis.conf

# ---- 3. service user ---------------------------------------------------------
if ! id "$WM_USER" >/dev/null 2>&1; then
  log "Creating service user $WM_USER"
  useradd -m -s /bin/bash "$WM_USER"
fi
WM_UID="$(id -u "$WM_USER")"
WM_HOME="$(getent passwd "$WM_USER" | cut -d: -f6)"
loginctl enable-linger "$WM_USER"
# The user's systemd instance starts with linger; wait for its bus.
for _ in $(seq 1 30); do [ -S "/run/user/$WM_UID/bus" ] && break; sleep 1; done
[ -S "/run/user/$WM_UID/bus" ] || die "user manager for $WM_USER did not start"
# Run from $WM_HOME, not the caller's directory: rootless podman re-execs into
# its user namespace and must chdir to the current directory, which fails when
# the repo lives in another user's 0700 home ("cannot chdir ... Permission
# denied / Error: setting up the process"). The subshell keeps our own cwd.
as_wm() ( cd "$WM_HOME" && runuser -u "$WM_USER" -- env XDG_RUNTIME_DIR="/run/user/$WM_UID" \
          DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$WM_UID/bus" "$@" )

# ---- 4. firewall ------------------------------------------------------------
if systemctl is-active -q firewalld; then
  log "Opening 3000/tcp and mDNS in firewalld"
  firewall-cmd -q --permanent --add-port=3000/tcp
  firewall-cmd -q --permanent --add-service=mdns
  firewall-cmd -q --reload
fi

# ---- 5. files ---------------------------------------------------------------
CFG="$WM_HOME/.config/worldmonitor"
QDIR="$WM_HOME/.config/containers/systemd"
UDIR="$WM_HOME/.config/systemd/user"
log "Installing Quadlet units → $QDIR"
install -d -o "$WM_USER" -g "$WM_USER" -m 700 "$CFG" "$WM_HOME/.config/containers" "$QDIR" \
        "$UDIR/podman-auto-update.timer.d"
install -o "$WM_USER" -g "$WM_USER" -m 644 "$HERE"/quadlet/* "$QDIR/"
install -o "$WM_USER" -g "$WM_USER" -m 755 "$HERE/seed-loop.sh" "$CFG/seed-loop.sh"
install -o "$WM_USER" -g "$WM_USER" -m 644 "$HERE/systemd/podman-auto-update.timer.override.conf" \
        "$UDIR/podman-auto-update.timer.d/override.conf"
if [ "$WITH_OPENCLAW" = 1 ]; then
  log "Installing the OpenClaw agent files → $CFG/openclaw"
  install -d -o "$WM_USER" -g "$WM_USER" -m 755 "$CFG/openclaw" "$CFG/openclaw/skills/worldmonitor-sitrep"
  install -o "$WM_USER" -g "$WM_USER" -m 755 "$HERE/openclaw/register-automations.sh" "$CFG/openclaw/"
  install -o "$WM_USER" -g "$WM_USER" -m 644 "$HERE/openclaw/wm-hourly-sitrep.txt" "$HERE/openclaw/mcp-servers.json" "$CFG/openclaw/"
  install -o "$WM_USER" -g "$WM_USER" -m 644 "$HERE/openclaw/skills/worldmonitor-sitrep/SKILL.md" "$CFG/openclaw/skills/worldmonitor-sitrep/"
  install -o "$WM_USER" -g "$WM_USER" -m 644 "$HERE/systemd/openclaw-automations.service" "$UDIR/"
else
  # Not wanted (the default): take down anything an earlier --with-openclaw
  # run left behind. openclaw.env and the two volumes are kept for later.
  as_wm systemctl --user disable --now openclaw-automations.service >/dev/null 2>&1 || true
  as_wm systemctl --user stop openclaw.service >/dev/null 2>&1 || true
  as_wm podman rmi -i quay.io/ryan_nix/openclaw-openshift:latest >/dev/null 2>&1 || true
  rm -f "$QDIR/openclaw.container" "$QDIR/openclaw-config.volume" "$QDIR/openclaw-workspace.volume" "$UDIR/openclaw-automations.service"
fi

# ---- 6. secrets / keys -------------------------------------------------------
ENV_FILE="$CFG/.env"
if [ -n "$ENV_SRC" ]; then
  [ -f "$ENV_SRC" ] || die "--env file not found: $ENV_SRC"
  log "Using existing env file $ENV_SRC"
  install -o "$WM_USER" -g "$WM_USER" -m 600 "$ENV_SRC" "$ENV_FILE"
elif [ ! -f "$ENV_FILE" ]; then
  log "Creating $ENV_FILE"
  install -o "$WM_USER" -g "$WM_USER" -m 600 "$HERE/env.example" "$ENV_FILE"
fi
setvar() {  # setvar NAME VALUE — set or append, never duplicate
  if grep -qE "^$1=" "$ENV_FILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"; else printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"; fi
}
getvar() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2-; }
# Generated secrets — same formats as podman/deploy.sh; only filled if empty.
[ -n "$(getvar REDIS_PASSWORD)" ]          || setvar REDIS_PASSWORD "$(openssl rand -hex 32)"
[ -n "$(getvar REDIS_TOKEN)" ]             || setvar REDIS_TOKEN "$(openssl rand -hex 32)"
[ -n "$(getvar WM_SESSION_SECRET)" ]       || setvar WM_SESSION_SECRET "$(openssl rand -hex 32)"
[ -n "$(getvar WORLDMONITOR_VALID_KEYS)" ] || setvar WORLDMONITOR_VALID_KEYS "wm_$(openssl rand -hex 24)"
[ -n "$(getvar RELAY_SHARED_SECRET)" ]     || setvar RELAY_SHARED_SECRET "$(openssl rand -hex 32)"
[ -n "$(getvar WORLDMONITOR_SEED_REFRESH_KEY)" ] || setvar WORLDMONITOR_SEED_REFRESH_KEY "$(openssl rand -hex 32)"
[ -n "$(getvar INTEL_HISTORY_SECRET)" ]    || setvar INTEL_HISTORY_SECRET "$(openssl rand -hex 32)"
# The self-hosted intel-history archive (quadlet/intel-archive.container).
setvar INTEL_HISTORY_URL        "http://intel-archive:8080"
# Derived values (Quadlet cannot expand ${VAR} in Environment= lines).
setvar SRH_TOKEN                "$(getvar REDIS_TOKEN)"
setvar SRH_CONNECTION_STRING    "redis://:$(getvar REDIS_PASSWORD)@redis:6379"
setvar UPSTASH_REDIS_REST_TOKEN "$(getvar REDIS_TOKEN)"
setvar WORLDMONITOR_RELAY_KEY   "$(getvar RELAY_SHARED_SECRET)"
if [ -z "$(getvar OPENROUTER_API_KEY)" ]; then
  printf '\n  OpenRouter API key (for the AI briefs — use a dedicated, spend-capped key):\n  > '
  read -r key </dev/tty
  [ -n "$key" ] && setvar OPENROUTER_API_KEY "$key" || warn "no OpenRouter key — AI panels will show UNAVAILABLE until one is set in $ENV_FILE"
fi
# Optional data-source keys (all free registrations). Enter to skip; only
# asked for when blank, so re-running never nags. Same list as podman/deploy.sh -keys (keep the two in step).
askopt() {  # askopt VAR "label"
  [ -n "$(getvar "$1")" ] && return 0
  printf '  %s (optional, Enter to skip):\n  > ' "$2"
  read -r v </dev/tty
  [ -n "$v" ] && setvar "$1" "$v"
  return 0
}
echo
askopt WINDY_API_KEY     "Windy key — live webcams tile (api.windy.com, free tier)"
askopt DTM_API_KEY       "IOM DTM key — displacement panel (dtm-apim-portal.iom.int)"
askopt CLOUDFLARE_API_TOKEN "Cloudflare Radar token — outages map layer (Account > Radar > Read)"
askopt UCDP_ACCESS_TOKEN "UCDP token — armed-conflict data"
askopt AISSTREAM_API_KEY "AISStream key — live ships and carrier strike groups on the map (aisstream.io)"
askopt ACLED_EMAIL       "ACLED login email — needs a Research-tier account (a .edu address); the old API key does not work"
[ -n "$(getvar ACLED_EMAIL)" ] && askopt ACLED_PASSWORD "ACLED password"
askopt FINNHUB_API_KEY   "Finnhub key — market data"
askopt FRED_API_KEY      "FRED key — economic data"
askopt GROQ_API_KEY      "Groq key — fast inference"
chown "$WM_USER:$WM_USER" "$ENV_FILE"; chmod 600 "$ENV_FILE"

# ---- 6b. OpenClaw agent -----------------------------------------------------
OC_ENV="$CFG/openclaw.env"
if [ "$WITH_OPENCLAW" = 1 ]; then
  log "Configuring the OpenClaw agent"
  [ -f "$OC_ENV" ] || install -o "$WM_USER" -g "$WM_USER" -m 600 "$HERE/openclaw/openclaw.env.example" "$OC_ENV"
  ocset() { if grep -qE "^$1=" "$OC_ENV"; then sed -i "s|^$1=.*|$1=$2|" "$OC_ENV"; else printf '%s=%s\n' "$1" "$2" >> "$OC_ENV"; fi; }
  ocget() { grep -E "^$1=" "$OC_ENV" | head -1 | cut -d= -f2-; }
  [ -n "$(ocget OPENCLAW_GATEWAY_TOKEN)" ] || ocset OPENCLAW_GATEWAY_TOKEN "$(openssl rand -hex 32)"
  # A second World Monitor key, dedicated to the agent: appended to
  # WORLDMONITOR_VALID_KEYS (comma-separated upstream) so it can be revoked on
  # its own. Idempotent: only minted once, only appended once.
  if [ -z "$(ocget OPENCLAW_MCP_KEY_WORLDMONITOR)" ]; then
    k="wm_$(openssl rand -hex 24)"
    ocset OPENCLAW_MCP_KEY_WORLDMONITOR "$k"
    setvar WORLDMONITOR_VALID_KEYS "$(getvar WORLDMONITOR_VALID_KEYS),$k"
  fi
  # Model: OpenRouter by default, on the same spend-capped key. Purdue GenAI
  # Studio later = edit the three OPENCLAW_OPENAI_* lines in $OC_ENV.
  [ -n "$(ocget OPENCLAW_OPENAI_API_KEY)" ] || ocset OPENCLAW_OPENAI_API_KEY "$(getvar OPENROUTER_API_KEY)"
  # The MCP spec is one line of JSON in the env file (Quadlet has no file refs).
  ocset OPENCLAW_MCP_SERVERS "$(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1])),separators=(",",":")))' "$HERE/openclaw/mcp-servers.json")"
  # The dashboard's "Ask" overlay talks to OpenClaw's OpenAI-compatible API
  # through the app's nginx, which holds the gateway token (never the browser).
  ocset OPENCLAW_HTTP_CHAT_COMPLETIONS 1
  # Tools: World Monitor MCP, plus read/write for the SITREP snapshot file.
  # No shell, browser or gateway maintenance.
  ocset OPENCLAW_TOOLS_PROFILE minimal
  ocset OPENCLAW_TOOLS_ALSO_ALLOW "bundle-mcp,read,write"
  ocset OPENCLAW_TOOLS_DENY gateway
  chown "$WM_USER:$WM_USER" "$OC_ENV"; chmod 600 "$OC_ENV"
fi
# Ask overlay wiring for the dashboard container: on with OpenClaw, off without.
ASK_BEFORE="$(getvar WM_ASK_UPSTREAM)|$(getvar WM_ASK_TOKEN)"
if [ "$WITH_OPENCLAW" = 1 ]; then
  setvar WM_ASK_UPSTREAM "http://openclaw:18789"
  setvar WM_ASK_TOKEN "$(ocget OPENCLAW_GATEWAY_TOKEN)"
else
  setvar WM_ASK_UPSTREAM ""
  setvar WM_ASK_TOKEN ""
fi
ASK_CHANGED=0
[ "$ASK_BEFORE" = "$(getvar WM_ASK_UPSTREAM)|$(getvar WM_ASK_TOKEN)" ] || ASK_CHANGED=1

# ---- 7. pull + start ----------------------------------------------------------
log "Pulling images as $WM_USER (first time only — a few minutes)"
IMAGES="quay.io/ryan_nix/worldmonitor:latest
        quay.io/ryan_nix/worldmonitor:relay-latest
        quay.io/ryan_nix/worldmonitor:redis-rest-latest
        docker.io/library/redis:8-alpine"
[ "$WITH_OPENCLAW" = 1 ] && IMAGES="$IMAGES quay.io/ryan_nix/openclaw-openshift:latest"
for img in $IMAGES; do
  as_wm podman pull -q "$img" >/dev/null
done
log "Starting the stack"
as_wm systemctl --user daemon-reload
as_wm systemctl --user reset-failed >/dev/null 2>&1 || true
as_wm systemctl --user start worldmonitor.service seeders.service
# A running dashboard only reads WM_ASK_* at start.
[ "$ASK_CHANGED" = 1 ] && as_wm systemctl --user restart worldmonitor.service
if [ "$WITH_OPENCLAW" = 1 ]; then
  as_wm systemctl --user start openclaw.service
  as_wm systemctl --user enable --now openclaw-automations.service >/dev/null
fi
# User timers are enabled by writing the timers.target.wants link ourselves
# instead of `systemctl --user enable`: on Fedora 45 (systemd + Podman 6.2)
# enable fails for podman-auto-update.timer with "Unit …/timers.target.wants/
# podman-auto-update.timer does not exist" even though the unit is installed.
# The link is all enable would create; -sfn also repairs a stale one. A timer
# that still will not start is a warning, not a reason to abandon the install.
enable_user_timer() {  # enable_user_timer NAME.timer
  local src="" d
  for d in "$UDIR" /etc/systemd/user /usr/lib/systemd/user; do
    [ -f "$d/$1" ] && { src="$d/$1"; break; }
  done
  [ -n "$src" ] || { warn "$1 not found — skipped"; return 0; }
  install -d -o "$WM_USER" -g "$WM_USER" -m 755 "$UDIR/timers.target.wants"
  ln -sfn "$src" "$UDIR/timers.target.wants/$1"
  chown -h "$WM_USER:$WM_USER" "$UDIR/timers.target.wants/$1"
  as_wm systemctl --user daemon-reload
  as_wm systemctl --user start "$1" || warn "$1 did not start — check: systemctl --user status $1"
}
install -o "$WM_USER" -g "$WM_USER" -m 644 "$HERE/systemd/wm-image-prune.service" "$HERE/systemd/wm-image-prune.timer" "$UDIR/"
enable_user_timer podman-auto-update.timer
enable_user_timer wm-image-prune.timer

# ---- 8. OS updates + weekly reboot -------------------------------------------
log "Enabling automatic OS updates and the Sunday 04:30 reboot window"
if [ -f /etc/dnf/automatic.conf ]; then
  sed -i 's/^apply_updates *=.*/apply_updates = yes/; s/^upgrade_type *=.*/upgrade_type = security/' /etc/dnf/automatic.conf
fi
systemctl enable --now dnf5-automatic.timer >/dev/null 2>&1 \
  || systemctl enable --now dnf-automatic.timer >/dev/null 2>&1 \
  || warn "could not enable a dnf automatic timer — check 'systemctl list-timers'"
install -m 644 "$HERE/systemd/wm-weekly-reboot.service" "$HERE/systemd/wm-weekly-reboot.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now wm-weekly-reboot.timer >/dev/null

# ---- 9. report --------------------------------------------------------------
echo
log "Done. Waiting for the dashboard to answer…"
for _ in $(seq 1 60); do curl -fsS -o /dev/null http://127.0.0.1:3000/ && break; sleep 2; done
IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
cat <<REPORT

  World Monitor is up.

    On this box:   http://localhost:3000
    On the LAN:    http://$HOSTNAME_NEW.local:3000   or   http://${IP:-<ip>}:3000

  Panels fill in over 2–3 minutes; market/economic panels after the first
  seed pass (~15–20 min). Status any time:

    sudo -u $WM_USER XDG_RUNTIME_DIR=/run/user/$WM_UID systemctl --user status worldmonitor ais-relay intel-archive redis-rest redis seeders
    cd / && sudo -u $WM_USER XDG_RUNTIME_DIR=/run/user/$WM_UID podman auto-update --dry-run   # what tonight would pull

  Keys live in: $ENV_FILE  (edit, then: systemctl --user restart worldmonitor seeders)
  Optional wall-display mode:  sudo ./kiosk/setup-kiosk.sh
REPORT
if [ "$WITH_OPENCLAW" = 1 ]; then cat <<REPORT

  OpenClaw agent: running (hourly SITREP at :07). The chat tab is OFF until you
  set OPENCLAW_UI=1 in $OC_ENV and restart the kiosk session (or reboot).
  Control UI on this box only:  http://localhost:18789/?token=<OPENCLAW_GATEWAY_TOKEN from $OC_ENV>
  If the UI asks to pair this browser the first time, approve it with:
    cd / && sudo -u $WM_USER XDG_RUNTIME_DIR=/run/user/$WM_UID podman exec openclaw node dist/index.js devices list
    cd / && sudo -u $WM_USER XDG_RUNTIME_DIR=/run/user/$WM_UID podman exec openclaw node dist/index.js devices approve <id>
REPORT
fi
