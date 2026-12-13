#!/bin/bash
# Daily image check for the prebuilt-image overlay (sandbox-quay).
#
# The OpenShift counterpart of podman-auto-update on the NUC. Each Deployment
# below runs a Quay tag (such as :latest) with imagePullPolicy: Always. The job
# asks Quay for the tag's current digest and compares it with the digest it
# last rolled out, recorded on the Deployment as wm-image-digest/<container>.
# When they differ it restarts the Deployment (which pulls the tag again) and,
# once the rollout is ready, records the new digest. Nothing changes when Quay
# has nothing new.
#
# It follows tags and never pins digests. Pinning (Dec. 2026) broke pulls the
# same day: CI assembles `latest` from unlabeled image copies that Quay deletes
# once `latest` moves, so a pinned digest went "manifest unknown" after the
# next build. Deployments left pinned by that version are moved back to the
# tag they followed (wm-image-follow/<container>).
#
# Rollback: if a new image isn't ready in time, `oc rollout undo` returns to
# the previous pod template. For a RollingUpdate Deployment the old pod is
# still running the old image, so that is a real rollback. OpenClaw uses
# Recreate, so its old pod is already gone and any new pod pulls the tag
# again; the job reports it and exits 1, and the fix is to pin OpenClaw to a
# known version tag. The digest is recorded only after a good rollout, so a
# failed update is retried the next night.
#
# On a Deployment with no recorded digest (first run, or after deploy.sh), the
# job compares Quay with the digest the running pods report, and records it
# without a restart when they match.
#
# Ordered so the dashboard's dependencies go first and OpenClaw goes last:
# OpenClaw holds an MCP session to the dashboard, so it restarts whenever the
# dashboard does, to reconnect cleanly.
set -u

DEPLOYMENTS="${DEPLOYMENTS:-redis-rest ais-relay intel-archive worldmonitor openclaw}"
WATCH_PREFIX="${WATCH_PREFIX:-quay.io/}"
ROLLOUT_TIMEOUT="${ROLLOUT_TIMEOUT:-600s}"
KEY="wm-image-digest"          # Deployment annotation: wm-image-digest/<container>
FOLLOW="wm-image-follow"       # left by the digest-pinning version
export HOME="${HOME:-/tmp}"
[ -w "$HOME" ] || export HOME=/tmp

case "$(uname -m)" in
  aarch64|arm64) ARCH=arm64 ;;
  *) ARCH=amd64 ;;
esac

log() { echo "[image-update] $*"; }
short() { printf '%s' "${1:7:12}"; }

# Digest Quay serves for a tag (the manifest list digest for multi-arch tags);
# PLATFORM_DIGEST is this architecture's image, which a pod's imageID may show.
QUAY_DIGEST=""
PLATFORM_DIGEST=""
quay_digest() {
  local out line
  QUAY_DIGEST=""; PLATFORM_DIGEST=""
  if ! out="$(oc image info "$1" --filter-by-os="linux/$ARCH" 2>&1)"; then
    log "could not read $1 from the registry: $(printf '%s' "$out" | tail -n 1)"
    return 1
  fi
  while IFS= read -r line; do
    case "$line" in
      "Digest:"*)        PLATFORM_DIGEST="${line##* }"; QUAY_DIGEST="$PLATFORM_DIGEST" ;;
      "Manifest List:"*) QUAY_DIGEST="${line##* }" ;;
    esac
  done <<< "$out"
  [[ "$QUAY_DIGEST" == sha256:* ]] || { log "no digest in the registry's answer for $1"; return 1; }
}

# Digest the Deployment's running pods report for a container, if any. Only a
# registry digest (repo@sha256:...) counts; a bare image ID does not.
running_digest() {   # deployment container
  local sel id
  sel="$(oc get deploy "$1" -o go-template='{{range $k, $v := .spec.selector.matchLabels}}{{$k}}={{$v}},{{end}}' 2>/dev/null)"
  [ -n "$sel" ] || return 1
  id="$(oc get pods -l "${sel%,}" --field-selector=status.phase=Running \
        -o jsonpath="{range .items[*]}{range .status.containerStatuses[?(@.name==\"$2\")]}{.imageID}{\"\\n\"}{end}{end}" 2>/dev/null | head -n 1)"
  [[ "$id" =~ @(sha256:[0-9a-f]{64}) ]] || return 1
  printf '%s\n' "${BASH_REMATCH[1]}"
}

annotation() {   # deployment key
  oc get deploy "$1" -o "jsonpath={.metadata.annotations.$2}" 2>/dev/null
}

roll() {   # deployment, after it was restarted or its template changed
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
    if [ "$(oc get deploy "$d" -o jsonpath='{.spec.strategy.type}' 2>/dev/null)" = "Recreate" ]; then
      log "$d: rolled back, but it uses Recreate: its new pod pulls the same tag again." \
          "Pin it to a known version tag (oc set image ...) until a fixed image is published."
    else
      log "$d: rolled back; the old pod kept running the previous image"
    fi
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

  restart=""        # a restart is needed (the template is unchanged)
  template_changed=""
  record=""         # "container=digest" pairs to record after a good rollout
  containers="$(oc get deploy "$d" -o jsonpath='{range .spec.template.spec.containers[*]}{.name}{" "}{.image}{" "}{.imagePullPolicy}{"\n"}{end}')"
  while read -r name image policy; do
    [ -n "$name" ] || continue
    case "$image" in "$WATCH_PREFIX"*) ;; *) continue ;; esac

    if [[ "$image" == *@sha256:* ]]; then
      follow="$(annotation "$d" "$FOLLOW/$name")"
      if [ -z "$follow" ]; then
        log "$d/$name: pinned by hand to ${image#*@}, leaving it alone"
        continue
      fi
      # Left pinned by the digest-pinning version: go back to the tag.
      log "$d/$name: unpinning, back to $follow"
      oc set image "deploy/$d" "$name=$follow" >/dev/null && template_changed=1
      oc annotate deploy "$d" "$FOLLOW/$name-" >/dev/null 2>&1 || true
      image="$follow"
    fi
    [ "$policy" = "Always" ] || log "$d/$name: imagePullPolicy is ${policy:-unset}, so a restart may reuse the cached image"

    quay_digest "$image" || continue
    new="$QUAY_DIGEST"
    old="$(annotation "$d" "$KEY/$name")"

    if [ -z "$old" ]; then
      running="$(running_digest "$d" "$name")" || running=""
      if [ -n "$running" ] && { [ "$running" = "$new" ] || [ "$running" = "$PLATFORM_DIGEST" ]; }; then
        log "$d/$name: up to date ($(short "$new")); recording it"
        oc annotate deploy "$d" --overwrite "$KEY/$name=$new" >/dev/null
        continue
      fi
      old="${running:-unknown}"
    fi
    if [ "$old" = "$new" ]; then
      log "$d/$name: up to date ($(short "$new"))"
      continue
    fi
    if [ "$old" = "unknown" ]; then
      log "$d/$name: running image unknown -> $(short "$new") ($image)"
    else
      log "$d/$name: $(short "$old") -> $(short "$new") ($image)"
    fi
    restart=1
    record="$record $name=$new"
  done <<< "$containers"

  if [ -z "$restart" ] && [ -z "$template_changed" ]; then
    # OpenClaw's MCP session to the dashboard does not survive a dashboard
    # restart, so restart OpenClaw after a dashboard update even when its own
    # image is unchanged.
    if [ "$d" = "openclaw" ] && [ -n "$dashboard_rolled" ]; then
      log "openclaw: restarting to reconnect to the updated dashboard"
      oc rollout restart deploy/openclaw >/dev/null && { roll openclaw || failed="$failed openclaw"; }
    fi
    continue
  fi

  if [ -n "$restart" ] && [ -z "$template_changed" ]; then
    oc rollout restart "deploy/$d" >/dev/null
  fi
  if roll "$d"; then
    for pair in $record; do
      oc annotate deploy "$d" --overwrite "$KEY/${pair%%=*}=${pair#*=}" >/dev/null
    done
    [ "$d" = "worldmonitor" ] && dashboard_rolled=1
  else
    failed="$failed $d"
  fi
done

if [ -n "$failed" ]; then
  log "rolled back or failed:$failed"
  exit 1
fi
log "done"
