#!/usr/bin/env bash
# =============================================================================
# Why is a story missing from the world brief? Run the check in the dashboard
# =============================================================================
#   scripts/check-world-brief.sh ["topic|regex"]     OpenShift (default cuba|havana)
#   NS=other scripts/check-world-brief.sh iran       another project
#
# Lists the world brief's top stories and the ranked story pool behind them
# (importance score, articles, outlets, corroborating outlets), then where the
# stories matching the topic rank. Sent on stdin; nothing to paste.
# =============================================================================
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
NSARG=(); [[ -n "${NS:-}" ]] && NSARG=(-n "$NS")
exec oc exec -i ${NSARG[@]+"${NSARG[@]}"} deploy/worldmonitor -- \
  env TOPIC="${1:-cuba|havana}" node --input-type=module - < "${HERE}/check-world-brief.mjs"
