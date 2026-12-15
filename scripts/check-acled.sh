#!/usr/bin/env bash
# =============================================================================
# Check ACLED access from inside the World Monitor dashboard container
# =============================================================================
# Runs scripts/check-acled.mjs in the container, with the container's own
# ACLED_EMAIL / ACLED_PASSWORD: logs in to ACLED (OAuth) and asks for 14 days
# of Iran events. Prints status codes and counts, never the password or token.
#
#   scripts/check-acled.sh                 OpenShift, current project
#   scripts/check-acled.sh -n NAMESPACE    OpenShift, another project
#   scripts/check-acled.sh --podman [NAME] Podman (Mac compose or the NUC);
#                                          finds the container if NAME is omitted
#
# The script is sent on stdin, so nothing long is pasted into a terminal.
# =============================================================================
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
JS="${HERE}/check-acled.mjs"
NODE=(node --input-type=module -)

case "${1:-}" in
  --podman)
    NAME="${2:-}"
    if [[ -z "$NAME" ]]; then
      NAME="$(podman ps --format '{{.Names}}' | grep -E '(^|[-_])worldmonitor([-_][0-9]+)?$' | head -1 || true)"
      [[ -n "$NAME" ]] || { echo "No running worldmonitor container found; pass its name."; exit 1; }
    fi
    exec podman exec -i "$NAME" "${NODE[@]}" < "$JS"
    ;;
  -n)
    [[ -n "${2:-}" ]] || { echo "-n needs a namespace"; exit 1; }
    exec oc exec -i -n "$2" deploy/worldmonitor -- "${NODE[@]}" < "$JS"
    ;;
  ""|-h|--help)
    [[ "${1:-}" == "" ]] || { sed -n 2,15p "$0"; exit 0; }
    exec oc exec -i deploy/worldmonitor -- "${NODE[@]}" < "$JS"
    ;;
  *)
    echo "Unknown option: $1 (try -h)"; exit 1 ;;
esac
