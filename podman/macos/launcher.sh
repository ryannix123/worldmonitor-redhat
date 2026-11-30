#!/bin/bash
# =============================================================================
# The shell half of "World Monitor.app".
#
# The app (World Monitor.applescript) only shows dialogs and progress; every
# step that touches Podman lives here. The app calls this file from the repo
# checkout on each launch, so a `git pull` fixes launcher bugs without
# rebuilding the app.
#
# Commands (one per call, from the app):
#   status        prints "running" or "stopped"
#   engine        makes sure Podman's VM exists and is running (rootless)
#   haskey        prints "yes" if the OpenRouter key is saved, else "no"
#   setup         first-run .env, key taken from OPENROUTER_API_KEY in the env
#   start | update | stop    the matching ./deploy.sh command
#   wait          waits up to 3 minutes for http://localhost:3000
#   others        how many containers are running that aren't World Monitor's
#   machine-stop  shuts down Podman's VM
#   log           opens the log in Console
#
# Exit codes the app understands: 10 Podman not installed, 11 no compose
# provider, 12 dashboard didn't answer in time. Any other failure prints the
# last lines of the log on stderr, which the app shows in its error dialog.
# =============================================================================
set -uo pipefail

# Apps launched from Finder get a bare PATH. Cover Homebrew (Apple Silicon and
# Intel), the Podman Desktop / podman.io installer, and Podman Desktop's
# user-local compose binary.
export PATH="/opt/homebrew/bin:/usr/local/bin:/opt/podman/bin:$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

HERE="$(cd "$(dirname "$0")" && pwd)"
PODMAN_DIR="$(cd "$HERE/.." && pwd)"
DEPLOY="$PODMAN_DIR/deploy.sh"
LOG="$HOME/Library/Logs/World Monitor.log"
URL="http://localhost:3000"
mkdir -p "$(dirname "$LOG")"

stamp() { printf '\n==== %s  %s ====\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOG"; }

# Last few log lines, colour codes stripped, on stderr; then fail.
fail_tail() {
  tail -n 6 "$LOG" | sed "s/$(printf '\033')\[[0-9;]*m//g" >&2
  exit 1
}

# Run a command with all output going to the log.
run() { stamp "$*"; "$@" >>"$LOG" 2>&1 || fail_tail; }

# deploy.sh with no terminal attached: it takes keys from the environment and
# never stops to prompt.
deploy() { run /bin/bash "$DEPLOY" "$@" </dev/null; }

# The compose project is the folder name ("podman"). docker-compose names the
# container podman-worldmonitor-1, podman-compose podman_worldmonitor_1.
wm_container_up() {
  podman ps --format '{{.Names}}' 2>/dev/null | grep -qE '^podman[-_]worldmonitor[-_]1$'
}

case "${1:-}" in
  status)
    if wm_container_up && curl -fsS -o /dev/null -m 3 "$URL"; then
      echo running
    else
      echo stopped
    fi
    ;;

  engine)
    command -v podman >/dev/null 2>&1 || exit 10
    if ! podman info >/dev/null 2>&1; then
      if [ -z "$(podman machine list --format '{{.Name}}' 2>/dev/null)" ]; then
        # First time on this Mac: create Podman's VM. Rootless (the default).
        # Half the Mac's cores (2-6) and half its memory (4-8 GB).
        cpus=$(( $(sysctl -n hw.ncpu) / 2 ))
        (( cpus < 2 )) && cpus=2
        (( cpus > 6 )) && cpus=6
        mem=$(( $(sysctl -n hw.memsize) / 1048576 / 2 ))
        (( mem < 4096 )) && mem=4096
        (( mem > 8192 )) && mem=8192
        run podman machine init --cpus "$cpus" --memory "$mem"
      fi
      stamp "podman machine start"
      # "already running" / "already starting" are fine as long as it answers.
      podman machine start >>"$LOG" 2>&1 || podman info >/dev/null 2>&1 || fail_tail
    fi
    podman compose version >/dev/null 2>&1 || exit 11
    ;;

  haskey)
    if grep -qE '^OPENROUTER_API_KEY=.+' "$PODMAN_DIR/.env" 2>/dev/null; then echo yes; else echo no; fi
    ;;

  setup)
    # Strip whitespace a paste can carry along.
    OPENROUTER_API_KEY="$(printf '%s' "${OPENROUTER_API_KEY:-}" | tr -d '[:space:]')"
    export OPENROUTER_API_KEY
    [ -n "$OPENROUTER_API_KEY" ] || { echo "No OpenRouter key was given." >&2; exit 1; }
    deploy -setup
    ;;

  start)  deploy ;;
  update) deploy -update ;;
  stop)   deploy -stop ;;

  wait)
    for _ in $(seq 1 90); do
      curl -fsS -o /dev/null -m 3 "$URL" && exit 0
      sleep 2
    done
    exit 12
    ;;

  others)
    podman ps --format '{{.Names}}' 2>/dev/null | grep -vcE '^podman[-_]' || true
    ;;

  machine-stop)
    run podman machine stop
    ;;

  log)
    touch "$LOG"
    open -a Console "$LOG"
    ;;

  *)
    echo "usage: $0 status|engine|haskey|setup|start|update|stop|wait|others|machine-stop|log" >&2
    exit 2
    ;;
esac
