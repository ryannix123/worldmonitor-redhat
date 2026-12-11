# Sandbox overlay — prebuilt Quay image

Deploys the UBI 10 image built by the nightly CI, instead of building in-cluster.
This is the overlay for a repeatable demo: no BuildConfig, no ImageStream, no
20-minute build, no build-pod memory quota to fit.

```bash
oc login --token=... --server=https://api.sandbox-....openshiftapps.com:6443
./deploy.sh -o overlays/sandbox-quay -E OPENROUTER_API_KEY
```

Or without the deploy script:

```bash
# secrets first (the deploy script does this for you)
oc apply -k overlays/sandbox-quay
```

## Private Quay repo

Quay repos are private by default. If yours is private, the pull fails with
`ImagePullBackOff` until you add a pull secret:

```bash
oc create secret docker-registry quay-pull \
  --docker-server=quay.io \
  --docker-username='ryan_nix+worldmonitor_ci' \
  --docker-password='<robot token>'
oc secrets link default quay-pull --for=pull
```

Making the repo public under Quay → Repository Settings avoids this entirely and
is fine for a public-data demo.

## Difference from overlays/sandbox

| | sandbox | sandbox-quay |
|---|---|---|
| Image source | in-cluster BuildConfig | quay.io/ryan_nix/worldmonitor |
| Build time | ~5 min | none (pull only) |
| ImageStream + trigger | yes | removed |
| Everything else | identical | identical |

## Updating

CI pushes a new `latest` (and a `<sha>` tag) nightly. A CronJob,
`worldmonitor-image-update` (from `addons/image-update`), checks Quay every day
at 05:00 Central for `redis-rest`, `ais-relay`, `worldmonitor` and, if it is
deployed, `openclaw`.

Each of those Deployments follows a tag but runs a pinned digest
(`quay.io/ryan_nix/worldmonitor@sha256:…`). When the tag moves, the job pins
the new digest, which rolls the Deployment; a Deployment with nothing new is
left alone. If a new image isn't ready within 10 minutes, the job runs
`oc rollout undo`, which returns to the previous pinned digest, and exits 1.
Because the old revision names an exact digest, the rollback holds even for
OpenClaw's Recreate strategy and for pods restarted later.

```bash
oc logs job/$(oc get jobs -l app.kubernetes.io/name=worldmonitor-image-update \
  -o jsonpath='{.items[-1:].metadata.name}')                       # last run
oc create job --from=cronjob/worldmonitor-image-update image-update-now  # run now
oc patch cronjob/worldmonitor-image-update -p '{"spec":{"suspend":true}}' # pause
```

The tag each container follows is the Deployment annotation
`wm-image-follow/<container>`. To follow a different tag, set the image to
that tag, for example
`oc set image deploy/openclaw openclaw-gateway=quay.io/ryan_nix/openclaw-openshift:openclaw-2026.12.6-1`;
the next run pins it. A digest you pin by hand without that annotation is left
alone.

`./deploy.sh` (`oc apply -k`) sets the images back to their tags, so the next
run pins them again, which restarts each Deployment once even when nothing is
new. The check uses `oc image info` anonymously, so the Quay repos must be
public.

To roll by hand instead: `oc rollout restart deploy/worldmonitor`.


## Pausing and resuming

```bash
./deploy.sh --sleep   # scale everything to 0 and suspend the CronJobs
./deploy.sh --wake    # bring it back (also after the Sandbox idler)
```

`--sleep` keeps volumes, secrets and config, and stops everything that could
call the AI model, including the scheduled jobs (`oc scale` alone leaves
CronJobs running). `--wake` resumes only the CronJobs `--sleep` suspended. The
relay needs a few minutes after waking to refill satellite and fleet data.

## The AIS relay requires a key to start

`ais-relay` hard-exits at startup without `AISSTREAM_API_KEY` — it does not
degrade gracefully, it CrashLoopBackOffs. If you scale the relay up, supply the
key first:

```bash
./deploy.sh -o overlays/sandbox-quay \
  -E OPENROUTER_API_KEY \
  -e AISSTREAM_API_KEY=<your aisstream key>
oc scale deploy/ais-relay --replicas=1
```

Get a free key at https://aisstream.io. Without the relay, the maritime,
Hormuz-tracker, and chokepoint-rate panels stay empty; everything else works.
