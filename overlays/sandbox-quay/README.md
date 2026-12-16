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

Each of those Deployments runs a tag (such as `latest`). The job compares
the tag's current digest on Quay with the digest it last rolled out (the
Deployment annotation `wm-image-digest/<container>`); when they differ it
restarts the Deployment, which pulls the tag again, and records the new digest
once the rollout is ready. A Deployment with nothing new is left alone. If a
new image isn't ready within 10 minutes, the job runs `oc rollout undo` and
exits 1; the update is retried the next night.

The rollback keeps the old image only where the old pod is still running,
which is every Deployment except OpenClaw (Recreate). If an OpenClaw update
fails, pin it to a known version tag until a fixed image is published, for
example
`oc set image deploy/openclaw openclaw-gateway=quay.io/ryan_nix/openclaw-openshift:openclaw-2026.12.7`.

The job follows tags and never pins digests: CI builds `latest` from image
copies that Quay deletes once `latest` moves, so a pinned digest stops
pulling after the next build. A restart (`oc rollout restart`) also picks up
a new image, since the Deployments pull their tag on every start.

```bash
oc logs job/$(oc get jobs -l app.kubernetes.io/name=worldmonitor-image-update \
  -o jsonpath='{.items[-1:].metadata.name}')                       # last run
oc create job --from=cronjob/worldmonitor-image-update image-update-now  # run now
oc patch cronjob/worldmonitor-image-update -p '{"spec":{"suspend":true}}' # pause
```

The check uses `oc image info` anonymously, so the Quay repos must be public.

To roll by hand instead: `oc rollout restart deploy/worldmonitor`.


## Pausing and resuming

```bash
./deploy.sh --sleep   # scale everything to 0 and suspend the CronJobs
./deploy.sh --wake    # bring it back (also after the Sandbox idler)
```

`--sleep` keeps volumes, secrets and config, and stops everything that could
call the AI model, including the scheduled jobs (`oc scale` alone leaves
CronJobs running). `--wake` resumes only the CronJobs `--sleep` suspended.

On wake:

- **Images:** the new pods pull each tag again (`imagePullPolicy: Always`), so
  you get the overnight build. `--wake` clears the update job's record of the
  last image it rolled out on those Deployments, so the 05:00 run records the
  running images instead of restarting everything a second time. A bad image
  pulled on wake is not rolled back automatically, unlike the 05:00 job.
- **Data:** Redis keeps its data, but entries that expired overnight are gone.
  `--wake` waits for Redis, the relay and the dashboard, then starts the news
  digest, military and hourly seeder jobs right away rather than at their next
  slot (the hourly seeders could otherwise be up to an hour away). Ctrl-C
  during the wait is safe: the jobs then run on schedule.
- **Config:** `--wake` doesn't apply manifests. After a PR that changes YAML
  (a new CronJob, env var or network policy), run a full
  `./deploy.sh -o overlays/sandbox-quay` once.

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
