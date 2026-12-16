#!/usr/bin/env bash
# =============================================================================
# World Monitor — deploy / teardown
# =============================================================================
# Default: generate secrets, apply the overlay, build if needed, wait.
# With -d: tear down everything the overlay created (see --keep-secrets).
# Idempotent — re-running deploy will not clobber existing secrets.
# =============================================================================
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: ./deploy.sh [options]

  -e KEY=VALUE     Set an API key. Repeatable.
                   e.g. -e OPENROUTER_API_KEY=sk-or-v1-... -e GROQ_API_KEY=gsk_...
  -E KEY           Read the value for KEY from stdin (prompt, no echo).
                   Safer than -e: nothing lands in shell history or `ps`.
  -o OVERLAY       Overlay path (default: overlays/sno).
  -d               Delete (tear down) what the overlay created, then exit.
                   Prompts for confirmation unless --yes is given.
  -s               Seed now (break-glass): reseed Redis without redeploying.
                   Suspends the hourly CronJob, clears any orphaned seed jobs,
                   fires ONE clean pass, then resumes the CronJob. Use when
                   panels read "No data" and you don't want a full redeploy.
      --keep-secrets   With -d, keep the generated secrets (Redis creds, relay
                       secret, API keys). Recommended — regenerating Redis
                       credentials causes a password mismatch on next deploy.
      --yes            Skip the confirmation prompt (for scripted teardown).
      --wait-seed      With deploy or -s, block until the seed pass completes
                       and print a summary, instead of returning immediately.
      --sleep          Pause everything without deleting it: scale World
                       Monitor's Deployments (and OpenClaw's) to 0 and suspend
                       their CronJobs, so nothing runs or calls the AI model.
                       Volumes, secrets and config stay. Then exit.
      --wake           Undo --sleep, or recover after the Developer Sandbox
                       idler: scale back up and resume the CronJobs --sleep
                       suspended (ones you suspended yourself stay suspended).
                       New pods pull the latest images. Then waits for the
                       relay and dashboard and runs the news digest, military
                       and hourly seeder jobs right away (Ctrl-C skips that).
                       Does not apply manifest changes: run a full deploy
                       after a PR that changes YAML.
  -h               This help.

Environment:
  OVERLAY          Same as -o.
  MODEL            Ollama model to pull on SNO (default: llama3.2:3b).

Notes on -e:
  A value passed with -e is visible in your shell history and in `ps` output
  while the script runs. For a personal homelab that is usually fine. For a
  shared box or a screen-shared demo, prefer -E, or prefix the command with a
  space if your shell has HISTCONTROL=ignorespace.

Examples:
  ./deploy.sh -o overlays/sandbox -E OPENROUTER_API_KEY
  ./deploy.sh -o overlays/sandbox -e OPENROUTER_API_KEY=sk-or-v1-...
  ./deploy.sh -o overlays/sandbox-quay -d --keep-secrets   # tear down, keep creds
  ./deploy.sh -o overlays/sandbox-quay -d --yes            # tear down everything
  ./deploy.sh -o overlays/sandbox-quay -s                  # break-glass reseed
  ./deploy.sh -o overlays/sandbox-quay -s --wait-seed      # reseed and wait for it
  ./deploy.sh --sleep                                      # pause, keep everything
  ./deploy.sh --wake                                       # bring it back
USAGE
}

declare -a CLI_KEYS=()
DO_DELETE=false
DO_SEED=false
KEEP_SECRETS=false
ASSUME_YES=false
WAIT_SEED=false
DO_SLEEP=false
DO_WAKE=false

# getopts handles only short options; pull the long ones out of argv first.
declare -a ARGV=()
for a in "$@"; do
  case "$a" in
    --keep-secrets) KEEP_SECRETS=true ;;
    --yes)          ASSUME_YES=true ;;
    --wait-seed)    WAIT_SEED=true ;;
    --sleep)        DO_SLEEP=true ;;
    --wake)         DO_WAKE=true ;;
    *)              ARGV+=("$a") ;;
  esac
done
# ${ARGV[@]+...}: bash 3.2 (macOS) with set -u treats an empty array as unbound,
# so "./deploy.sh --wake" alone failed with "ARGV[@]: unbound variable".
set -- ${ARGV[@]+"${ARGV[@]}"}

while getopts ":e:E:o:dsh" opt; do
  case "$opt" in
    e)
      [[ "$OPTARG" == *=* ]] || { echo "-e expects KEY=VALUE, got: $OPTARG"; exit 1; }
      CLI_KEYS+=("$OPTARG")
      ;;
    E)
      [[ "$OPTARG" == *=* ]] && { echo "-E expects just KEY (no =VALUE)"; exit 1; }
      # Prefer /dev/tty so the prompt works even when the script is piped.
      # With no controlling terminal (CI, `sh deploy.sh < /dev/null`) fall back
      # to plain stdin so this degrades to a readable error instead of a crash.
      # `[[ -r /dev/tty ]]` is true even where opening it fails (containers with
      # no controlling terminal), so probe with an actual write.
      if { : > /dev/tty; } 2>/dev/null; then
        printf 'Value for %s: ' "$OPTARG" > /dev/tty
        IFS= read -rs _val < /dev/tty
        printf '\n' > /dev/tty
      else
        IFS= read -rs _val || true
      fi
      [[ -n "${_val:-}" ]] || {
        echo "No value read for $OPTARG. With no terminal available, pipe it in:"
        echo "  echo 'sk-or-v1-...' | ./deploy.sh -E $OPTARG"
        exit 1
      }
      CLI_KEYS+=("${OPTARG}=${_val}")
      unset _val
      ;;
    o) OVERLAY="$OPTARG" ;;
    d) DO_DELETE=true ;;
    s) DO_SEED=true ;;
    h) usage; exit 0 ;;
    \?) echo "Unknown option: -$OPTARG"; usage; exit 1 ;;
    :) echo "-$OPTARG requires an argument"; usage; exit 1 ;;
  esac
done
shift $((OPTIND - 1))

# Overlay selects the target profile. Namespace is whatever `oc` is already
# pointed at — nothing here creates or switches namespaces, so this works
# identically on a self-managed cluster and on Developer Sandbox.
OVERLAY="${OVERLAY:-overlays/sno}"
SECRETS="${OVERLAY}/secrets"

info() { printf '\033[1;32m==>\033[0m %s\n' "$1"; }

command -v oc >/dev/null || { echo "oc not found in PATH"; exit 1; }
oc whoami >/dev/null || { echo "Not logged in. Run: oc login ..."; exit 1; }

NS="$(oc project -q)"
[[ -d "$OVERLAY" ]] || { echo "No such overlay: $OVERLAY"; exit 1; }

# --- Seeding helper ----------------------------------------------------------
# One clean seed pass, collision-proof. Today's failure mode was two passes
# running at once: the deploy-time init job and the :17 CronJob tick stacking
# on each other, each taking the other's per-key Redis locks and both leaving
# the contested keys (market-breadth, fear-greed) unseeded. This function makes
# a single pass the only pass:
#   1. suspend the CronJob so no scheduled tick can start mid-pass
#   2. delete any finished/orphaned seeder jobs so locks from a dead pass clear
#   3. create ONE fresh job and (optionally) wait for it
#   4. resume the CronJob on the way out — ALWAYS, even on failure (trap)
#
# Returns without waiting unless WAIT_SEED=true. Safe to call from deploy or -s.
run_seed_pass() {
  oc -n "$NS" get cronjob/worldmonitor-seeders >/dev/null 2>&1 || {
    info "No seeder CronJob in this overlay — skipping seed"
    return 0
  }

  # Resume-on-exit guard: if anything below fails, we must not leave the hourly
  # CronJob suspended (that would silently stop all future refreshes).
  _resume_cron() {
    oc -n "$NS" patch cronjob/worldmonitor-seeders \
      -p '{"spec":{"suspend":false}}' >/dev/null 2>&1 || true
  }
  trap _resume_cron RETURN

  info "Suspending hourly CronJob to run one uncontested pass"
  oc -n "$NS" patch cronjob/worldmonitor-seeders \
    -p '{"spec":{"suspend":true}}' >/dev/null 2>&1 || true

  # Clear prior seeder jobs (init-*, manual-*, or CronJob-spawned). A completed
  # job's pod may still hold a stale per-key lock; deleting the jobs releases
  # them so this pass starts on a clean field.
  local OLD
  OLD="$(oc -n "$NS" get jobs \
    -l app.kubernetes.io/name=worldmonitor-seeders -o name 2>/dev/null || true)"
  if [[ -n "$OLD" ]]; then
    info "Clearing $(echo "$OLD" | wc -l | tr -d ' ') prior seed job(s)"
    # shellcheck disable=SC2086
    oc -n "$NS" delete $OLD --ignore-not-found >/dev/null 2>&1 || true
  fi

  local SEED_JOB="seeders-init-$(date +%Y%m%d-%H%M%S)"
  if ! oc -n "$NS" create job --from=cronjob/worldmonitor-seeders "$SEED_JOB" >/dev/null 2>&1; then
    info "Could not start seed job — will populate at the next cron tick (:17)"
    return 1   # trap resumes the CronJob
  fi
  info "Started seed job ${SEED_JOB}"

  if [[ "$WAIT_SEED" == true ]]; then
    info "Waiting for seed pass to finish (~20 min; slow reference feeds first)"
    # activeDeadlineSeconds on the job caps a pathological run; give oc headroom.
    if oc -n "$NS" wait --for=condition=complete "job/${SEED_JOB}" \
         --timeout=45m >/dev/null 2>&1; then
      info "Seed pass complete:"
      oc -n "$NS" logs "job/${SEED_JOB}" 2>/dev/null | grep -E '^Done:' | tail -1 \
        | sed 's/^/  /' || true
    else
      info "Seed job did not report complete within 45m — check:"
      info "  oc -n $NS logs job/${SEED_JOB} | tail -20"
      return 1   # trap resumes the CronJob
    fi
  else
    info "  watch:  oc -n $NS logs -f job/${SEED_JOB} | grep '→ seed-'"
    info "  panels populate in the background; refresh the tab as they fill"
  fi
  # trap _resume_cron runs here on normal return too — CronJob comes back on.
  return 0
}

# --- Sleep / wake (--sleep, --wake) ----------------------------------------
# Pause the stack without deleting anything, and bring it back. Covers World
# Monitor (label app.kubernetes.io/part-of=worldmonitor) and the OpenClaw
# Deployment from openclaw/deploy-openclaw.sh. --sleep records each
# Deployment's replica count and marks the CronJobs it suspends, so --wake
# restores exactly that and leaves CronJobs you paused yourself alone.
# Deployments with no record (e.g. scaled down by the Sandbox idler) wake at 1.
if [[ "$DO_SLEEP" == true && "$DO_WAKE" == true ]]; then
  echo "Use --sleep or --wake, not both."; exit 1
fi
if [[ "$DO_SLEEP" == true || "$DO_WAKE" == true ]]; then
  SEL='app.kubernetes.io/part-of=worldmonitor'
  REPLICAS_ANN='worldmonitor/sleep-replicas'
  SUSPENDED_ANN='worldmonitor/suspended-by-sleep'
  # Plain strings, not mapfile/arrays: macOS ships bash 3.2.
  DEPLOYS="$(oc get deploy -l "$SEL" -o name; oc get deploy openclaw -o name 2>/dev/null || true)"
  CRONJOBS="$(oc get cronjob -l "$SEL" -o name)"
  [[ -n "$DEPLOYS" ]] || { echo "No World Monitor Deployments in namespace '$NS'."; exit 1; }

  if [[ "$DO_SLEEP" == true ]]; then
    info "Putting World Monitor to sleep in '$NS'"
    for cj in $CRONJOBS; do
      if [[ "$(oc get "$cj" -o jsonpath='{.spec.suspend}')" == "true" ]]; then
        echo "  $cj already suspended (left as is)"
      else
        oc patch "$cj" --type=merge -p "{\"spec\":{\"suspend\":true},\"metadata\":{\"annotations\":{\"$SUSPENDED_ANN\":\"true\"}}}" >/dev/null
        echo "  $cj suspended"
      fi
    done
    # Jobs already running finish on their own; nothing new starts.
    for d in $DEPLOYS; do
      r="$(oc get "$d" -o jsonpath='{.spec.replicas}')"
      [[ "${r:-0}" -gt 0 ]] && oc annotate "$d" --overwrite "$REPLICAS_ANN=$r" >/dev/null
      oc scale "$d" --replicas=0 >/dev/null
      echo "  $d scaled to 0 (was ${r:-0})"
    done
    info "Asleep. Nothing runs or calls the AI model. Volumes, secrets and config are kept."
    echo "    Bring it back with: ./deploy.sh --wake"
  else
    info "Waking World Monitor in '$NS'"
    WOKEN=""   # Deployments scaled up from below their target: their pods are new
    wake_one() {   # deployment
      local d="$1" want have
      want="$(oc get "$d" -o jsonpath="{.metadata.annotations['worldmonitor/sleep-replicas']}")"
      want="${want:-1}"
      have="$(oc get "$d" -o jsonpath='{.spec.replicas}')"
      if [[ "${have:-0}" -ge "$want" ]]; then
        echo "  $d already at $have"
      else
        oc scale "$d" --replicas="$want" >/dev/null
        echo "  $d scaled to $want"
        WOKEN="$WOKEN $d"
      fi
      oc annotate "$d" "$REPLICAS_ANN-" >/dev/null 2>&1 || true
    }
    # Redis and redis-rest first, and wait for them: the relay seeds its feeds
    # as soon as it starts, and writes them through redis-rest. Started
    # together, the relay's boot writes failed (ECONNREFUSED to redis-rest),
    # and feeds like satellites stayed empty until their next cycle (2 h).
    STORE="$(printf '%s\n' $DEPLOYS | grep -E '/(redis|redis-rest)$' || true)"
    for d in $STORE; do wake_one "$d"; done
    for d in $STORE; do
      if oc rollout status "$d" --timeout=5m >/dev/null 2>&1; then
        echo "  $d ready"
      else
        echo "  $d not ready after 5 minutes; starting the rest anyway (check: oc get pods)"
      fi
    done
    for d in $(printf '%s\n' $DEPLOYS | grep -vE '/(redis|redis-rest)$'); do wake_one "$d"; done
    for cj in $CRONJOBS; do
      if [[ "$(oc get "$cj" -o jsonpath="{.metadata.annotations['worldmonitor/suspended-by-sleep']}")" == "true" ]]; then
        oc patch "$cj" --type=merge -p "{\"spec\":{\"suspend\":false},\"metadata\":{\"annotations\":{\"$SUSPENDED_ANN\":null}}}" >/dev/null
        echo "  $cj resumed"
      elif [[ "$(oc get "$cj" -o jsonpath='{.spec.suspend}')" == "true" ]]; then
        echo "  $cj stays suspended (it was suspended before --sleep)"
      fi
    done

    # New pods pulled each tag again (imagePullPolicy: Always), so the record
    # of the image the update job last rolled out is stale; the 05:00
    # image-update run would see a "new" digest and restart everything again.
    # Clearing the record makes that run compare the running pods with Quay
    # and just record them (addons/image-update/image-update.sh, first run).
    for d in $WOKEN; do
      for k in $(oc get "$d" -o go-template='{{range $k, $v := .metadata.annotations}}{{$k}}{{"\n"}}{{end}}' 2>/dev/null | grep '^wm-image-digest/' || true); do
        oc annotate "$d" "$k-" >/dev/null 2>&1 || true
      done
    done

    # Wait for the pods the data jobs depend on, then run those jobs now
    # instead of at their next slot (the hourly seeders could be an hour away,
    # and Redis entries expired overnight). Ctrl-C here is safe: the stack is
    # up, the jobs just run on schedule instead.
    info "Waiting for Redis, the relay and the dashboard"
    ready=true
    for d in redis redis-rest ais-relay worldmonitor; do
      oc get deploy "$d" >/dev/null 2>&1 || continue
      [[ "$(oc get deploy "$d" -o jsonpath='{.spec.replicas}')" -gt 0 ]] || continue
      if oc rollout status "deploy/$d" --timeout=5m >/dev/null 2>&1; then
        echo "  $d ready"
      else
        echo "  $d not ready after 5 minutes"; ready=false
      fi
    done
    if [[ "$ready" != true ]]; then
      echo "  Not starting the data jobs early; they run on their schedules. Check: oc get pods"
      exit 0
    fi

    info "Refreshing data now (news digest, military feeds, hourly seeders)"
    stamp="$(date +%s)"
    for cj in $CRONJOBS; do
      name="${cj#*/}"
      case "$name" in *digest-warmer|*military-seeders|*-seeders) ;; *) continue ;; esac
      if [[ "$(oc get "$cj" -o jsonpath='{.spec.suspend}')" == "true" ]]; then
        echo "  $name is suspended, skipping"; continue
      fi
      if [[ -n "$(oc get "$cj" -o jsonpath='{.status.active}')" ]]; then
        echo "  $name is already running, skipping"; continue
      fi
      # Keep only this wake's job: manual jobs are not cleaned up by every
      # CronJob's history limit.
      for old in $(oc get jobs -o name | grep "^job.batch/$name-wake-" || true); do
        oc delete "$old" --wait=false >/dev/null 2>&1 || true
      done
      if oc create job --from="$cj" "$name-wake-$stamp" >/dev/null; then
        echo "  started job/$name-wake-$stamp"
      else
        echo "  could not start $name (it runs on its schedule)"
      fi
    done
    info "Awake. Panels fill in over the next few minutes as the jobs finish."
    echo "    Watch: oc get jobs -w"
  fi
  exit 0
fi

# --- Teardown (-d) -----------------------------------------------------------
if [[ "$DO_DELETE" == true ]]; then
  echo "About to delete everything the overlay '$OVERLAY' created in namespace"
  echo "'$NS':"
  echo
  # Show exactly what will go. `oc delete -k --dry-run` lists the targeted
  # objects without touching them — no surprises.
  oc delete -k "$OVERLAY" --dry-run=client 2>/dev/null \
    | sed 's/^/  would delete: /' || true
  echo

  if [[ "$KEEP_SECRETS" == true ]]; then
    echo "Secrets will be KEPT (--keep-secrets)."
  else
    echo "Secrets WILL be deleted. Re-deploying will generate NEW Redis"
    echo "credentials — fine for a fresh start, but any kept PVC data becomes"
    echo "unreadable. Use --keep-secrets to avoid this."
  fi
  echo

  if [[ "$ASSUME_YES" != true ]]; then
    if { : > /dev/tty; } 2>/dev/null; then
      printf 'Type the namespace name (%s) to confirm: ' "$NS" > /dev/tty
      IFS= read -r _confirm < /dev/tty
    else
      IFS= read -r _confirm || true
    fi
    [[ "${_confirm:-}" == "$NS" ]] || { echo "Confirmation did not match. Aborted."; exit 1; }
    unset _confirm
  fi

  # `oc delete -k` removes only the objects the kustomization declares — not
  # other things sharing the namespace. Secrets are generated objects, so they
  # are part of that set; to keep them, delete everything else by label instead.
  if [[ "$KEEP_SECRETS" == true ]]; then
    # secretGenerator output does NOT carry the base's part-of label (the label
    # transformer runs on base resources, not overlay-generated ones), so a
    # label-scoped delete of everything-but-secrets naturally leaves them alone.
    # Delete each concrete kind the overlay creates, excluding Secret.
    oc delete deployment,service,route,configmap,pvc,networkpolicy \
      -l app.kubernetes.io/part-of=worldmonitor -n "$NS" --ignore-not-found
    KEPT="$(oc get secret worldmonitor-redis worldmonitor-relay worldmonitor-apikeys \
             -n "$NS" -o name 2>/dev/null | wc -l | tr -d ' ')"
    echo "Kept ${KEPT} secret(s)."
  else
    oc delete -k "$OVERLAY" --ignore-not-found
  fi

  echo
  echo "Teardown complete. Remaining worldmonitor objects (should be empty or"
  echo "secrets-only):"
  oc get all,pvc,secret,configmap -l app.kubernetes.io/part-of=worldmonitor -n "$NS" 2>/dev/null || true
  exit 0
fi

# --- Seed now (-s), break-glass ---------------------------------------------
# Reseed an already-deployed stack without touching manifests, images, or
# secrets. This is the "panels went blank and I don't want to redeploy" path.
if [[ "$DO_SEED" == true ]]; then
  info "Break-glass reseed in namespace: $NS"
  run_seed_pass || true   # nonzero is already reported inside; CronJob resumed by trap
  info "Done."
  exit 0
fi

# --- Secrets -----------------------------------------------------------------
mkdir -p "$SECRETS"

# Generated secrets live in local files (redis.env, relay.env) that are not in
# git, so each machine has its own copy. The cluster Secret is the source of
# truth: whenever it exists, its values replace the local file before
# kustomize runs. Otherwise a missing file (a fresh clone, 2026-12-11) or an
# out-of-date one (a second Mac, 2026-12-13) is applied over the live Secret,
# and the pods started afterwards no longer match the running Redis and REST
# proxy (WRONGPASS / HTTP 401, half the panels "unavailable"). A local file
# that differed is kept as <file>.replaced-<time>. Values are generated only
# on a first install, when there is no Secret yet. To rotate one, change the
# Secret itself (oc edit secret ...) and restart the pods that use it.
# apikeys.env is different: it holds keys you enter, so it stays local-first
# and is only restored when missing (below).
sync_env_from_secret() {   # sync_env_from_secret FILE SECRET
  local file="$1" secret="$2" fresh
  oc get secret "$secret" -n "$NS" >/dev/null 2>&1 || return 0
  fresh="$(oc get secret "$secret" -n "$NS" -o json | python3 -c "
import base64, json, sys
data = json.load(sys.stdin).get('data', {}) or {}
for k in sorted(data):
    try: v = base64.b64decode(data[k]).decode()
    except Exception: v = ''
    print(f'{k}={v}')
")" || { echo "WARN: could not read Secret $secret; keeping the local $(basename "$file")"; return 0; }
  [[ -n "$fresh" ]] || return 0
  if [[ -s "$file" ]] && [[ "$(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$file" | sort)" == "$(printf '%s\n' "$fresh" | sort)" ]]; then
    return 0
  fi
  if [[ -s "$file" ]] && ! grep -q REPLACE_ME "$file"; then
    local backup
    backup="${file}.replaced-$(date +%Y%m%d-%H%M%S)"
    cp -p "$file" "$backup"
    chmod 600 "$backup"
    echo "WARN: $(basename "$file") differed from the cluster Secret $secret; using the cluster's values (old file kept as $(basename "$backup"))"
  else
    info "$(basename "$file") missing locally — restoring from the cluster Secret $secret"
  fi
  printf '%s\n' "$fresh" > "$file"
  chmod 600 "$file"
}
sync_env_from_secret "${SECRETS}/redis.env" worldmonitor-redis
sync_env_from_secret "${SECRETS}/relay.env" worldmonitor-relay

if [[ -f "${SECRETS}/redis.env" ]] && ! grep -q REPLACE_ME "${SECRETS}/redis.env"; then
  info "Redis secrets already generated"
else
  info "Generating Redis secrets"
  RP="$(openssl rand -hex 32)"
  RT="$(openssl rand -hex 32)"
  cat > "${SECRETS}/redis.env" <<EOF
REDIS_PASSWORD=${RP}
REDIS_TOKEN=${RT}
SRH_CONNECTION_STRING=redis://:${RP}@redis:6379
EOF
fi

# Generated internal secrets. Each is APPENDED only if absent, rather than
# treating the file as all-or-nothing: an existing relay.env from an older
# revision would otherwise be left untouched and any newly-required key would
# be missing from the Secret, so the app pod fails with
# CreateContainerConfigError on an unresolvable secretKeyRef.
touch "${SECRETS}/relay.env"
[[ -s "${SECRETS}/relay.env" ]] && grep -q REPLACE_ME "${SECRETS}/relay.env" && : > "${SECRETS}/relay.env"

ensure_secret() {   # ensure_secret KEY VALUE DESCRIPTION
  local key="$1" val="$2" desc="$3"
  if grep -qE "^${key}=..*" "${SECRETS}/relay.env" 2>/dev/null; then
    return 0
  fi
  # Drop any empty-valued line for this key, then append a real one.
  if [[ -s "${SECRETS}/relay.env" ]]; then
    grep -vE "^${key}=" "${SECRETS}/relay.env" > "${SECRETS}/relay.env.tmp" || true
    mv "${SECRETS}/relay.env.tmp" "${SECRETS}/relay.env"
  fi
  printf '%s=%s\n' "$key" "$val" >> "${SECRETS}/relay.env"
  info "Generated ${key} (${desc})"
}

# Relay <-> app shared secret for the relay's own auth header.
ensure_secret RELAY_SHARED_SECRET "$(openssl rand -hex 32)" "relay auth"
# Dedicated relay->app warm-ping key. The app allowlists it via
# WORLDMONITOR_VALID_KEYS; the relay presents it as X-WorldMonitor-Key.
# wm_ prefix matches upstream's documented generation format.
ensure_secret WORLDMONITOR_RELAY_KEY "wm_$(openssl rand -hex 24)" "warm-ping key"
# Signs the lightweight wm-session cookie. Without it the app cannot issue a
# browser session, so key-gated panels (Country Instability, cable health)
# return 401 "API key required" to the browser and render as UNAVAILABLE.
ensure_secret WM_SESSION_SECRET "$(openssl rand -hex 32)" "browser session signing"
# Seed-only refresh key: seed-resilience-scores presents it to the app's
# get-resilience-ranking?refresh=1 and the gateway compares it to its own copy.
# Without it the resilience seed FAILs and country-history, five-factor-scorecard
# and supply-vulnerability fail downstream, leaving Country Instability CACHED.
ensure_secret WORLDMONITOR_SEED_REFRESH_KEY "$(openssl rand -hex 32)" "resilience seed refresh"
# Key OpenClaw presents to World Monitor's MCP server (openclaw/deploy-openclaw.sh
# reads it from the Secret). Its own key, so it can be revoked on its own.
ensure_secret WORLDMONITOR_MCP_KEY "wm_$(openssl rand -hex 24)" "OpenClaw MCP key"
ensure_secret INTEL_HISTORY_SECRET "$(openssl rand -hex 32)" "intel-history archive"
# The app's enterprise-key allowlist: the relay key plus the MCP key. Rebuilt
# on every run from the two values above, so it can never drift from them.
_relay_key="$(grep -E '^WORLDMONITOR_RELAY_KEY=' "${SECRETS}/relay.env" | head -1 | cut -d= -f2-)"
_mcp_key="$(grep -E '^WORLDMONITOR_MCP_KEY=' "${SECRETS}/relay.env" | head -1 | cut -d= -f2-)"
grep -vE '^WORLDMONITOR_VALID_KEYS=' "${SECRETS}/relay.env" > "${SECRETS}/relay.env.tmp" || true
printf 'WORLDMONITOR_VALID_KEYS=%s,%s\n' "$_relay_key" "$_mcp_key" >> "${SECRETS}/relay.env.tmp"
mv "${SECRETS}/relay.env.tmp" "${SECRETS}/relay.env"
chmod 600 "${SECRETS}/relay.env"

# Provider keys are optional — every feature degrades gracefully without them.
#
# IMPORTANT: secrets/ is gitignored, so it exists only locally and is wiped by
# anything that re-extracts the repo. Creating a blank apikeys.env here and
# applying it would silently overwrite populated keys already in the cluster —
# which is exactly how a working deployment loses its credentials and the relay
# starts CrashLoopBackOff'ing on a missing AISSTREAM_API_KEY.
#
# So when the local file is absent, hydrate it from the live Secret first.
if [[ ! -f "${SECRETS}/apikeys.env" ]]; then
  if oc get secret worldmonitor-apikeys -n "$NS" >/dev/null 2>&1; then
    info "apikeys.env missing locally — restoring from the cluster Secret"
    # Reconstruct KEY=VALUE lines from the existing Secret so nothing is lost.
    oc get secret worldmonitor-apikeys -n "$NS" -o json \
      | python3 -c "
import base64, json, sys
data = json.load(sys.stdin).get('data', {}) or {}
for k in sorted(data):
    try: v = base64.b64decode(data[k]).decode()
    except Exception: v = ''
    print(f'{k}={v}')
" > "${SECRETS}/apikeys.env"
    RESTORED="$(grep -c '=..*' "${SECRETS}/apikeys.env" 2>/dev/null || echo 0)"
    info "restored ${RESTORED} populated key(s) from the cluster"
  else
    cat > "${SECRETS}/apikeys.env" <<'EOF'
# Optional. Each key enables one feature; the dashboard runs without any of them.
GROQ_API_KEY=
FINNHUB_API_KEY=
FRED_API_KEY=
EIA_API_KEY=
NASA_FIRMS_API_KEY=
AISSTREAM_API_KEY=
ACLED_EMAIL=
ACLED_PASSWORD=
WINDY_API_KEY=
DTM_API_KEY=
CLOUDFLARE_API_TOKEN=
EOF
  fi
fi

# Merge any -e / -E keys into apikeys.env. Existing keys are replaced in place
# rather than appended, so the file stays readable after repeated runs.
# Values are passed to python via argv, never interpolated into a shell string —
# an API key containing /, &, quotes, or spaces is handled correctly.
if (( ${#CLI_KEYS[@]} > 0 )); then
  for kv in "${CLI_KEYS[@]}"; do
    python3 - "${kv%%=*}" "${kv#*=}" "${SECRETS}/apikeys.env" <<'PY'
import os, re, sys
key, val, path = sys.argv[1], sys.argv[2], sys.argv[3]
lines = open(path).read().splitlines() if os.path.exists(path) else []
pat = re.compile(rf"^{re.escape(key)}=")
if any(pat.match(ln) for ln in lines):
    lines = [f"{key}={val}" if pat.match(ln) else ln for ln in lines]
else:
    lines.append(f"{key}={val}")
open(path, "w").write("\n".join(lines) + "\n")
PY
    info "Set ${kv%%=*}"
  done
  unset CLI_KEYS kv
fi

chmod 600 "${SECRETS}"/*.env

info "Deploying into namespace: $NS"

# --- Preflight: PVC size conflicts -------------------------------------------
# PVC storage requests are immutable downward. Switching from the SNO overlay
# (2Gi) to the sandbox overlay (1Gi) makes `oc apply` fail with:
#   spec.resources.requests.storage: Forbidden: field can not be less than
#   status.capacity
# Detect it and say what to do rather than letting the apply die mid-way.
WANT="$(${KUSTOMIZE:-oc kustomize} "$OVERLAY" 2>/dev/null \
  | awk '/^kind: PersistentVolumeClaim/{p=1} p&&/name: redis-data/{f=1} f&&/storage:/{print $2; exit}')"
HAVE="$(oc get pvc redis-data -o jsonpath='{.status.capacity.storage}' 2>/dev/null || true)"

if [[ -n "$HAVE" && -n "$WANT" && "$HAVE" != "$WANT" ]]; then
  # Compare as bytes so 1Gi vs 1024Mi does not read as a conflict.
  to_bytes() { python3 -c "
import sys,re
v=sys.argv[1]; m=re.match(r'^(\d+)([EPTGMK]i?)?$',v)
u={'Ki':1024,'Mi':1024**2,'Gi':1024**3,'Ti':1024**4,'K':1000,'M':1000**2,'G':1000**3,'T':1000**4}
print(int(m.group(1))*u.get(m.group(2) or '',1))" "$1"; }
  if (( $(to_bytes "$WANT") < $(to_bytes "$HAVE") )); then
    cat >&2 <<MSG

  PVC size conflict: redis-data exists at ${HAVE}, this overlay wants ${WANT}.
  Kubernetes cannot shrink a bound PVC, so the apply would fail.

  Redis is a cache here — nothing is lost by recreating it:

      oc delete deploy/redis --ignore-not-found
      oc delete pvc redis-data
      $0 $*

  Or keep the existing volume by removing the PersistentVolumeClaim block
  from ${OVERLAY}/patch-resources.yaml.

MSG
    exit 1
  fi
fi

# --- Apply -------------------------------------------------------------------
info "Applying manifests"
oc apply -k "$OVERLAY"

# The dashboard accepts only the keys in WORLDMONITOR_VALID_KEYS: the relay
# key and OpenClaw's MCP key. On 2026-12-13 the live Secret ended up holding
# only the relay key while relay.env listed both, so every Ask tool call got
# HTTP 401 ("bundle-mcp server 'worldmonitor' is not connected"). Check what
# actually landed and repair it from relay.env, which this script just wrote.
_live_valid="$(oc get secret worldmonitor-relay -n "$NS" -o jsonpath='{.data.WORLDMONITOR_VALID_KEYS}' 2>/dev/null | base64 -d 2>/dev/null || true)"
_want_valid="$(grep -E '^WORLDMONITOR_VALID_KEYS=' "${SECRETS}/relay.env" | head -1 | cut -d= -f2-)"
if [[ -n "$_want_valid" && "$_live_valid" != "$_want_valid" ]]; then
  echo "WARN: the live WORLDMONITOR_VALID_KEYS differs from ${SECRETS}/relay.env; repairing it (Ask's MCP calls would get 401)" >&2
  oc patch secret worldmonitor-relay -n "$NS" --type merge \
    -p "$(python3 -c 'import json,sys; print(json.dumps({"stringData": {"WORLDMONITOR_VALID_KEYS": sys.argv[1]}}))' "$_want_valid")" >/dev/null
  _restart_app_for_keys=true
fi
unset _live_valid _want_valid

# --- Build -------------------------------------------------------------------
# The frontend build is the long pole: npm ci on the full graph, then
# build-handlers, two corpus builders, tsc, and Vite. Expect 15-25 min on SNO.
# Builds run sequentially when the namespace is tight on CPU — two concurrent
# builds will simply queue, and the parallel form makes failures harder to read.
# A re-run while an earlier build is still going leaves redundant builds queued
# behind it, each rebuilding the same commit. Cancel them first.
RUNNING="$(oc get builds -o jsonpath='{range .items[?(@.status.phase=="Running")]}{.metadata.name}{"\n"}{end}' 2>/dev/null || true)"
PENDING="$(oc get builds -o jsonpath='{range .items[?(@.status.phase=="New")]}{.metadata.name}{"\n"}{end}' 2>/dev/null || true)"
STALE="$(printf '%s\n%s\n' "$RUNNING" "$PENDING" | grep -v '^$' || true)"
if [[ -n "$STALE" ]]; then
  info "Cancelling in-flight builds: $(echo $STALE | tr '\n' ' ')"
  # shellcheck disable=SC2086
  oc cancel-build $STALE >/dev/null 2>&1 || true
fi

# Overlays that deploy a prebuilt image (e.g. sandbox-quay) have no
# BuildConfig. Only build when one exists; otherwise the deployment just pulls
# from the external registry.
if oc -n "$NS" get bc/worldmonitor >/dev/null 2>&1; then
  info "Starting app build (this takes a while — the Vite build is heavy)"
  oc -n "$NS" start-build worldmonitor --wait \
    || { echo "App build failed. Logs: oc -n $NS logs -f bc/worldmonitor"; exit 1; }
else
  info "No BuildConfig — using prebuilt image from the registry"
fi

if oc -n "$NS" get bc/worldmonitor-ais-relay >/dev/null 2>&1 \
   && [[ "$(oc -n "$NS" get deploy/ais-relay -o jsonpath='{.spec.replicas}' 2>/dev/null)" != "0" ]]; then
  info "Starting relay build"
  oc -n "$NS" start-build worldmonitor-ais-relay --wait \
    || { echo "Relay build failed. Logs: oc -n $NS logs -f bc/worldmonitor-ais-relay"; exit 1; }
else
  info "Skipping relay build (relay scaled to 0)"
fi

# --- Wait --------------------------------------------------------------------
if [[ "${_restart_app_for_keys:-false}" == true ]]; then
  info "Restarting the dashboard so it reads the repaired WORLDMONITOR_VALID_KEYS"
  oc -n "$NS" rollout restart deploy/worldmonitor >/dev/null
fi
info "Waiting for rollouts"
for d in redis redis-rest ollama ais-relay intel-archive worldmonitor; do
  oc -n "$NS" get "deploy/$d" >/dev/null 2>&1 || continue
  # A deployment scaled to 0 (ais-relay in the sandbox overlay) never reports
  # a completed rollout, so treat it as done.
  if [[ "$(oc -n "$NS" get deploy/"$d" -o jsonpath='{.spec.replicas}')" == "0" ]]; then
    info "Skipping $d (scaled to 0)"
    continue
  fi
  oc -n "$NS" rollout status "deploy/$d" --timeout=15m
done

ROUTE="$(oc -n "$NS" get route worldmonitor -o jsonpath='{.spec.host}')"
info "Deployed: https://${ROUTE}"

# --- Pull a model (SNO overlay only) -----------------------------------------
if oc -n "$NS" get deploy/ollama >/dev/null 2>&1; then
  MODEL="${MODEL:-llama3.2:3b}"
  info "Pulling ${MODEL} into Ollama"
  OLLAMA_POD="$(oc -n "$NS" get pod -l app.kubernetes.io/name=ollama -o name | head -1)"
  oc -n "$NS" exec "$OLLAMA_POD" -- ollama pull "$MODEL"
fi

# --- Kick off an initial seed ------------------------------------------------
# A fresh deploy has an empty Redis cache, so every seeded panel reads
# "No data / Retrying" until a pass runs. The seeder CronJob only fires at :17,
# which could be up to an hour away — and if it fires WHILE this initial pass is
# still running (a ~20 min pass can easily straddle a :17 tick), the two passes
# collide and fight over per-key locks, which is how panels stay half-seeded.
#
# run_seed_pass() handles both problems: it suspends the CronJob for the
# duration of one clean pass and resumes it afterward, so the initial seed and
# the hourly schedule can never overlap. Only runs after the rollout wait above,
# so the app API the seeders call (WM_API_BASE_URL) is live before they start.
#
# By default this returns immediately (fire-and-forget). Pass --wait-seed to
# block until the pass completes — useful for scripted "deploy then verify".
# `|| true`: a seed hiccup must not fail an otherwise-successful deploy, and the
# CronJob is resumed by the function's own RETURN trap regardless.
run_seed_pass || true

info "Done."
