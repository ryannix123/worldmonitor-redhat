#!/usr/bin/env bash
# =============================================================================
# Why is a country brief empty? Run the diagnosis inside the dashboard container
# =============================================================================
#   scripts/check-country-brief.sh [CC] [extra,terms]     OpenShift (default IR)
#   NS=other scripts/check-country-brief.sh IR            another project
#
# Shows the news digest the brief grounds on (and the headlines naming the
# country), then calls the brief like Ask's get_country_brief and times it.
# The script is sent on stdin, so nothing long is pasted into a terminal.
# =============================================================================
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
NSARG=(); [[ -n "${NS:-}" ]] && NSARG=(-n "$NS")
exec oc exec -i ${NSARG[@]+"${NSARG[@]}"} deploy/worldmonitor -- \
  env CC="${1:-IR}" TERMS="${2:-}" node --input-type=module - < "${HERE}/check-country-brief.mjs"
