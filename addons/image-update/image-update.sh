#!/bin/bash
# Daily image check for the prebuilt-image overlay (sandbox-quay).
#
# The OpenShift counterpart of podman-auto-update on the NUC. Each Deployment
# below follows a Quay tag (such as :latest) but runs a pinned digest
# (repo@sha256:...). When Quay's digest for the tag changes, the job pins the
# new digest, which rolls the Deployment. Nothing changes when Quay has
# nothing new.
#
# Pinning is what makes rollback real. If a new image isn't ready in time,
# `oc rollout undo` returns to the previous pinned digest, so even a
# Recreate Deployment (OpenClaw) or a pod the Sandbox idler restarts later
# comes back on the old image, not on whatever the tag points at now.
#
# Which tag a Deployment follows is kept in an annotation on the Deployment,
# wm-image-follow/<container>. Setting a container back to a tag (as
# `oc apply -k` / deploy.sh does, or `oc set image ...:openclaw-2026.12.6-1`)
# makes that the tag to follow. A digest pinned by hand, without the
# annotation, is left alone.
#
# A tag that isn't pinned yet (right after deploy.sh) is first pinned to the
# digest its pods are running, then moved to the new digest, so there is
# always a known-good revision to return to.
#
# Ordered so the dashboard's dependencies go first and OpenClaw goes last:
# OpenClaw holds an MCP session to the dashboard, so it restarts whenever the
# dashboard does, to reconnect cleanly.
set -u

DEPLOYMENTS="${DEPLOYMENTS:-redis-rest ais-relay worldmonitor openclaw}"
WATCH_PREFIX="${WATCH_PREFIX:-quay.io/}"
ROLLOUT_TIMEOUT="${ROLLOUT_TIMEOUT:-600s}"
FOLLOW="wm-image-follow"       # Deployment annotation: wm-image-follow/<container>
LEGACY="wm-image-digest"       # pod-template annotation from the first version
export HOME="${HOME:-/tmp}"
[ -w "$HOME" ] || export HOME=/tmp

case "$(uname -m)" in
  aarch64|arm64) ARCH=arm64 ;;
  *) ARCH=amd64 ;;
esac

log() { echo "[image-update] $*"; }
short() { printf '%s' "${1:7:12}"; }

# repo:tag -> repo (a colon after the last slash is a tag; one before it is a port)
repo_of() {
  local ref="${1%@*}" last="${1##*/}"
  case "$last" in *:*) ref="${ref%:*}" ;; esac
  printf '%s\n' "$ref"
}

# Digest Quay serves for a tag: the manifest list digest for multi-arch tags,
# the image digest otherwise. Also sets PLATFORM_DIGEST (this architecture's
# image), which is what a pod's imageID may show instead.
PLATFORM_DIGEST=""
quay_digest() {
  local out line digest=""
  if ! out="$(oc image info "$1" --filter-by-os="linux/$ARCH" 2>&1)"; then
    log "could not read $1 from the registry: $(printf '%s' "$out" | tail -n 1)"
    return 1
  fi
  while IFS= read -r line; do
    case "$line" in
      "Digest:"*)        PLATFORM_DIGEST="${line##* }"; digest="$PLATFORM_DIGEST" ;;
      "Manifest List:"*) digest="${line##* }" ;;
    esac
  done <<< "$out"
  [[ "$digest" == sha256:* ]] || { log "no digest in the registry's answer for $1"; return 1; }
  QUAY_DIGEST="$digest"
}

# Digest the Deployment's running pods report for a container, if any.
running_digest() {   # deployment container
  local sel id
  sel="$(oc get deploy "$1" -o go-template='{{range $k, $v := .spec.selector.matchLabels}}{{$k}}={{$v}},{{end}}' 2>/dev/null)"
  [ -n "$sel" ] || return 1
  id="$(oc get pods -l "${sel%,}" --field-selector=status.phase=Running \
        -o jsonpath="{range .items[*]}{range .status.containerStatuses[?(@.name==\"$2\")]}{.imageID}{\"\\n\"}{end}{end}" 2>/dev/null | head -n 1)"
  # Only a registry digest (repo@sha256:...) is pullable; a bare image ID is not.
  [[ "$id" =~ @(sha256:[0-9a-f]{64}) ]] || return 1
  printf '%s\n' "${BASH_REMATCH[1]}"
}

annotation() {   # deployment key
  oc get deploy "$1" -o "jsonpath={.metadata.annotations.$2}" 2>/dev/null
}

# Pin one container to repo@digest and record the tag it follows.
pin() {   # deployment container follow digest
  local repo
  repo="$(repo_of "$3")"
  oc patch deploy "$1" --type=strategic -p "{
    \"metadata\":{\"annotations\":{\"$FOLLOW/$2\":\"$3\"}},
    \"spec\":{\"template\":{
      \"metadata\":{\"annotations\":{\"$LEGACY/$2\":null}},
      \"spec\":{\"containers\":[{\"name\":\"$2\",\"image\":\"$repo@$4\"}]}}}}" >/dev/null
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

  changed=""
  # Read the container list up front: pin/roll below change the Deployment.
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
      current="${image#*@}"
    else
      follow="$image"
      current=""
      [ "$policy" = "Always" ] || \
        log "$d/$name: imagePullPolicy is ${policy:-unset}; the pinned digest makes that moot"
    fi

    quay_digest "$follow" || continue
    new="$QUAY_DIGEST"
    platform="$PLATFORM_DIGEST"

    if [ -z "$current" ]; then
      # Following a bare tag. Pin what is running first, if it can be told,
      # so the update below has a revision to roll back to.
      running="$(running_digest "$d" "$name")" || running=""
      if [ -n "$running" ] && { [ "$running" = "$new" ] || [ "$running" = "$platform" ]; }; then
        log "$d/$name: up to date ($(short "$new")); pinning it"
        pin "$d" "$name" "$follow" "$new" && changed=1
        continue
      fi
      if [ -n "$running" ]; then
        log "$d/$name: pinning the running image ($(short "$running")) before updating"
        if pin "$d" "$name" "$follow" "$running" && roll "$d"; then
          current="$running"
        else
          log "$d/$name: could not pin the running image, skipping the update"
          failed="$failed $d"
          continue
        fi
      fi
    fi

    if [ "$current" = "$new" ] || { [ -n "$current" ] && [ "$current" = "$platform" ]; }; then
      log "$d/$name: up to date ($(short "$new"))"
      continue
    fi
    log "$d/$name: ${current:+$(short "$current") -> }$(short "$new") ($follow)"
    pin "$d" "$name" "$follow" "$new" && changed=1
  done <<< "$containers"

  if [ -z "$changed" ]; then
    # OpenClaw's MCP session to the dashboard does not survive a dashboard
    # restart, so restart OpenClaw after a dashboard update even when its own
    # image is unchanged.
    if [ "$d" = "openclaw" ] && [ -n "$dashboard_rolled" ]; then
      log "openclaw: restarting to reconnect to the updated dashboard"
      oc rollout restart deploy/openclaw >/dev/null && { roll openclaw || failed="$failed openclaw"; }
    fi
    continue
  fi

  if roll "$d"; then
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
