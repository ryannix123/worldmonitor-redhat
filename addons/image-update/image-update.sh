#!/bin/bash
# Daily image check for the prebuilt-image overlay (sandbox-quay).
#
# The OpenShift counterpart of podman-auto-update on the NUC: for each
# Deployment below, ask Quay for the current digest of every quay.io tag it
# runs. When a digest differs from the one recorded on the Deployment, record
# the new one in a pod-template annotation. Changing the template makes
# OpenShift roll the Deployment, and imagePullPolicy: Always makes the new pods
# pull the new image. Nothing changes when Quay has nothing new.
#
# If a rollout does not become ready in time, `oc rollout undo` puts the
# previous template back. The pods that were still serving keep running, so
# this is a real rollback, and the job exits 1 so the failure shows. The next
# run tries again.
#
# Ordered so the dashboard's dependencies go first and OpenClaw goes last:
# OpenClaw holds an MCP session to the dashboard, so it restarts whenever the
# dashboard does, to reconnect cleanly.
set -u

DEPLOYMENTS="${DEPLOYMENTS:-redis-rest ais-relay worldmonitor openclaw}"
WATCH_PREFIX="${WATCH_PREFIX:-quay.io/}"
ROLLOUT_TIMEOUT="${ROLLOUT_TIMEOUT:-600s}"
KEY="wm-image-digest"          # annotation: wm-image-digest/<container>
export HOME="${HOME:-/tmp}"
[ -w "$HOME" ] || export HOME=/tmp

case "$(uname -m)" in
  aarch64|arm64) ARCH=arm64 ;;
  *) ARCH=amd64 ;;
esac

log() { echo "[image-update] $*"; }

# Digest Quay currently serves for a tag. Multi-arch tags report the manifest
# list digest (the same for every architecture); single-arch tags report the
# image digest.
quay_digest() {
  local out line digest=""
  if ! out="$(oc image info "$1" --filter-by-os="linux/$ARCH" 2>&1)"; then
    log "could not read $1 from the registry: $(printf '%s' "$out" | tail -n 1)" >&2
    return 1
  fi
  while IFS= read -r line; do
    case "$line" in
      "Manifest List:"*) digest="${line##* }"; break ;;
      "Digest:"*)        digest="${line##* }" ;;
    esac
  done <<< "$out"
  [[ "$digest" == sha256:* ]] || { log "no digest in the registry's answer for $1" >&2; return 1; }
  printf '%s\n' "$digest"
}

recorded_digest() {   # deployment container
  local v
  v="$(oc get deploy "$1" -o "jsonpath={.spec.template.metadata.annotations.$KEY/$2}" 2>/dev/null)"
  printf '%s\n' "$v"
}

roll() {   # deployment, after its template changed
  local d="$1" replicas
  replicas="$(oc get deploy "$d" -o jsonpath='{.spec.replicas}' 2>/dev/null)"
  if [ "${replicas:-0}" = "0" ]; then
    log "$d: scaled to 0; the new image starts when it is scaled up"
    return 0
  fi
  if oc rollout status "deploy/$d" --timeout="$ROLLOUT_TIMEOUT" >/dev/null 2>&1; then
    log "$d: rolled out"
    return 0
  fi
  log "$d: not ready after $ROLLOUT_TIMEOUT, rolling back"
  if oc rollout undo "deploy/$d" >/dev/null 2>&1; then
    log "$d: rolled back to the previous image"
  else
    log "$d: rollback failed, check: oc rollout history deploy/$d"
  fi
  return 1
}

failed=""
dashboard_rolled=""

for d in $DEPLOYMENTS; do
  if ! oc get deploy "$d" >/dev/null 2>&1; then
    log "$d: not deployed, skipping"
    continue
  fi

  annotations=""
  while read -r name image policy; do
    [ -n "$name" ] || continue
    case "$image" in "$WATCH_PREFIX"*) ;; *) continue ;; esac
    if [[ "$image" == *@sha256:* ]]; then
      log "$d/$name: pinned to a digest, leaving it alone"
      continue
    fi
    [ "$policy" = "Always" ] || log "$d/$name: imagePullPolicy is ${policy:-unset}, so a restart may reuse the cached image"

    new="$(quay_digest "$image")" || continue
    old="$(recorded_digest "$d" "$name")"
    if [ "$new" = "$old" ]; then
      log "$d/$name: up to date (${new:7:12})"
      continue
    fi
    log "$d/$name: ${old:+${old:7:12} -> }${new:7:12} ($image)"
    annotations="${annotations:+$annotations,}\"$KEY/$name\":\"$new\""
  done < <(oc get deploy "$d" -o jsonpath='{range .spec.template.spec.containers[*]}{.name}{" "}{.image}{" "}{.imagePullPolicy}{"\n"}{end}')

  if [ -z "$annotations" ]; then
    # OpenClaw's MCP session to the dashboard does not survive a dashboard
    # restart, so restart OpenClaw after a dashboard update even when its own
    # image is unchanged.
    if [ "$d" = "openclaw" ] && [ -n "$dashboard_rolled" ]; then
      log "openclaw: restarting to reconnect to the updated dashboard"
      oc rollout restart deploy/openclaw >/dev/null && { roll openclaw || failed="$failed openclaw"; }
    fi
    continue
  fi

  if ! oc patch deploy "$d" --type=merge \
       -p "{\"spec\":{\"template\":{\"metadata\":{\"annotations\":{$annotations}}}}}" >/dev/null; then
    log "$d: could not update the Deployment"
    failed="$failed $d"
    continue
  fi
  if roll "$d"; then
    [ "$d" = "worldmonitor" ] && dashboard_rolled=1
  else
    failed="$failed $d"
  fi
done

if [ -n "$failed" ]; then
  log "rolled back:$failed"
  exit 1
fi
log "done"
