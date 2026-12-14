# World Monitor — run it locally with Podman

A live global-situation dashboard — armed conflict, military activity, aviation,
shipping, markets, and AI-written briefs — running entirely on your own machine.
No cluster, no cloud, no account. One script brings the whole stack up.

This is the local path for anyone who'd rather run containers with **Podman**
than Docker. If you're deploying to OpenShift instead, see the main
[README](./README.md).

> **Arm64 by default.** On Apple Silicon (M-series Macs) the prebuilt images
> pull and run with no changes. On Intel/AMD it's a one-line compose edit — see
> [Intel / AMD](#intel--amd-x86-64) at the end.

---

## Why Podman for this?

Podman does the same job as Docker here, but a few of its design choices matter
for a stack like this one:

- **No root daemon.** Docker runs everything through a single root-owned daemon;
  if it's compromised, so is the host. Podman is daemonless and runs your
  containers as *your* user, rootless by default. For a dashboard that pulls
  from the open internet all day, a smaller blast radius is the right default.
- **The containers already assume non-root.** These images run as an
  unprivileged user (UID 1001, the same restricted pattern OpenShift enforces).
  Podman's rootless model matches that exactly — what you run locally behaves
  like what runs in production, instead of "works as root on my laptop, breaks
  under the cluster's security policy."
- **No background service to babysit.** Nothing runs when you're not using it.
  The one Podman machine (a small Linux VM on macOS) starts when you want it and
  stops when you don't — no always-on daemon sitting in the background.
- **Same commands, drop-in.** `podman` is CLI-compatible with `docker`, and
  `podman compose` reads the same compose files. Nothing to relearn.

None of this requires Docker to be uninstalled — Podman coexists fine. It's just
the better fit for running a public-facing dashboard safely on a personal
machine.

---

## What you get

Five containers on a private network:

- `worldmonitor` — the dashboard (nginx + Node), on <http://localhost:3000>
- `ais-relay` — runs ~35 seeders *inline* on its own loops (UCDP, live market,
  aviation, AIS) and proxies the live ADS-B / AIS streams
- `seeders` — the missing scheduler: runs the other ~120 standalone
  `seed-*.mjs` scripts once on startup, then hourly. Without this, the panels
  those seeders feed (most of the market, economic, and energy widgets) render
  "no data" even with the right keys set. See [Seeding](#seeding) below.
- `redis` — the cache
- `redis-rest` — the Upstash-compatible REST proxy the app reads through

All prebuilt and pulled from Quay. Nothing compiles on your machine.

> **Why a separate seeders container?** The images ship ~156 seed scripts but
> nothing in the app or relay invokes the full set — upstream drives them with
> ~43 hosted cron jobs that a self-hosted deploy doesn't have. On OpenShift a
> CronJob fills that gap; here the `seeders` service does, using the relay image
> (which carries the scripts) with a `cd /app && sh scripts/run-seeders.sh`
> loop.

---

## Setup

### 1. Install Podman

```bash
brew install podman podman-compose
```

(Installing `podman-compose` gives `podman compose` a provider to use. If you
already have `docker-compose`, that works too — either satisfies it.)

### 2. Start Podman's engine

macOS runs containers in a small Linux VM. Create and start it once:

```bash
podman machine init
podman machine start
```

> **"only one VM can be active at a time"** just means you already have a Podman
> machine running. That's fine — skip `podman machine start` and continue.

### 3. Run it

```bash
cd podman
./deploy.sh
```

First run prompts for your API keys (only OpenRouter is needed for AI briefs;
the rest are optional and can be skipped with Enter), writes a `.env`, then
starts the stack. Later runs skip straight to starting.

Open <http://localhost:3000> once it's up. The map and news load immediately;
the conflict, military, and market panels fill in over 2–3 minutes as the feeds
catch up.

---

## Everyday use

```bash
./deploy.sh          # start (prompts for keys the first time)
./deploy.sh -stop    # stop, keeping your cached data
./deploy.sh -keys    # add optional data-source keys you skipped (ACLED, Windy, DTM…)
./deploy.sh -reset   # re-enter your keys from scratch
./deploy.sh -setup   # write .env without starting (no prompts when there's no terminal)
```

After a reboot the Podman engine stops too — `podman machine start`, then
`./deploy.sh`.

### Prefer an app? `macos/build-app.sh`

On a Mac, `./macos/build-app.sh` builds **World Monitor.app** into
`~/Applications`. Double-click it to start everything and open the dashboard;
double-click it again to **Open**, **Update** or **Stop**. It runs the same
`deploy.sh`, so the two are interchangeable. See [`macos/README.md`](macos/README.md).

---

## Ask panel (OpenClaw)

The **Ask** button in the bottom-right corner (or Ctrl-/) opens an analyst
that answers from World Monitor's live data — the same OpenClaw agent the NUC
and the OpenShift deployment use. It runs as the `openclaw` container:

- **Model:** OpenRouter, on the same key as the dashboard, with
  `anthropic/claude-haiku-5.5`. Put `OPENCLAW_OPENAI_BASE_URL`,
  `OPENCLAW_OPENAI_MODEL` and/or `OPENCLAW_OPENAI_API_KEY` in `.env` to use
  another OpenAI-compatible endpoint, then `./deploy.sh -update`.
- **Data:** World Monitor's MCP server, read-only tools only (the allowlist in
  `nuc/openclaw/mcp-servers.json`), with its own key that `deploy.sh` adds to
  `WORLDMONITOR_VALID_KEYS`.
- **No secret in the browser:** the page calls `/ask/` on the dashboard, whose
  nginx adds OpenClaw's gateway token and rate-limits to 6 questions a minute.
- `openclaw.env` is generated from `.env` on every start; edit `.env`, not it.
- Control UI, this Mac only: http://localhost:18789 (token is
  `OPENCLAW_GATEWAY_TOKEN` in `.env`).

Set a spending limit on the OpenRouter key: each question sends the agent's
instructions and tool list, tens of thousands of tokens.

## Seeding

The `seeders` container starts by building the news digest and running a short
**priority pass**: the seeders behind the World view's panels (Security
Advisories, Armed Conflict, Live Intelligence, Force Posture, the map layers,
then AI Insights and Escalation Monitor), so those fill in within a few
minutes. Then it does one full pass of ~150 scripts (**15–20 minutes**), and
repeats hourly. Change the priority list with `SEED_PRIORITY="seed-a seed-b"`
on the `seeders` service, or turn it off with `SEED_PRIORITY=none`. Watch it:

```bash
podman compose -f compose.local.yml logs -f seeders | grep -E 'OK|SKIP|FAIL|Done:'
```

- **`OK`** — wrote to Redis; the panel will populate.
- **`SKIP`** — the seeder's API key isn't set, or a lock is held, or the feed is
  intentionally off. Expected and harmless.
- **`FAIL (Failed gracefully …)`** — the upstream didn't answer. Many feeds are
  rate-limited or single-egress-IP-blocked and simply can't be seeded from one
  home IP; this is the app's design, not a local bug.
- The pass ends with a `Done: X ok, Y skipped, Z failed, W timed out` summary.

Seeders whose key you didn't set self-skip, so a big `SKIP` count is normal.
What stays empty regardless of keys: the hosted-cron feeds (GDELT intel,
portwatch, global tenders) and a few dead upstreams (BTC regime, Yahoo sector
heatmap) — none of those are fixable locally.

### The climate-bundle hang

One known rough edge: `seed-bundle-climate.mjs` spawns a
`seed-climate-zone-normals` child that can hang on an unreachable upstream.
Bundle seeders are **exempt** from the per-seeder timeout (they self-cap
per-section), so a hung child blocks the whole sequential pass behind it —
every panel alphabetically after "climate" waits.

If the pass stalls (the `OK`/`FAIL` count stops climbing and the last line is a
`seed-bundle-climate` with no result), free it by killing the stuck child:

```bash
podman exec podman-seeders-1 sh -c \
  'kill $(for p in /proc/[0-9]*/cmdline; do grep -q climate-zone-normals "$p" && \
   echo "${p%/cmdline}" | sed "s|/proc/||"; done) 2>/dev/null'
```

The pass then continues on its own. This recurs on each fresh run until the
bundle runner is fixed to cap that child; it's a known upstream issue, not a
misconfiguration.

---

## Getting the API keys

All optional except OpenRouter (for AI briefs). Every panel degrades gracefully
without its key.

| Key | What it powers | Where |
|---|---|---|
| `OPENROUTER_API_KEY` | AI briefs (the route to Claude) | <https://openrouter.ai> |
| `FRED_API_KEY` | Macro Stress, rates, breadth history, most FRED-derived econ panels | <https://fred.stlouisfed.org/docs/api/api_key.html> |
| `FINNHUB_API_KEY` | Earnings calendar, market metrics, metals/commodity quotes | <https://finnhub.io/register> |
| `GROQ_API_KEY` | Fast LLM inference for select brief/synthesis seeders | <https://console.groq.com> |
| `UCDP_ACCESS_TOKEN` | Armed-conflict events | free token — see main README |
| `AISSTREAM_API_KEY` | Live vessel positions | <https://aisstream.io> |
| `ACLED_EMAIL` / `ACLED_PASSWORD` | Second conflict source (OAuth login; a legacy ACLED "API key" is not accepted) | <https://acleddata.com> |
| `WINDY_API_KEY` | Live Webcams tile (free tier, low-res previews, attribution shown) | <https://api.windy.com> |
| `DTM_API_KEY` | Refugees & displacement (IOM DTM) | <https://dtm.iom.int> |
| `CLOUDFLARE_API_TOKEN` | Internet outages map layer. Custom token, **Account → Radar → Read** | <https://dash.cloudflare.com/profile/api-tokens> |

Optional extras the seed pass will use if present (skipped cleanly if not):
`NASA_FIRMS_API_KEY` (fire detections), `CLOUDFLARE_API_TOKEN` (internet
outages), `EIA_API_KEY` (US petroleum). Everything still degrades gracefully
without them.

The two Redis values (`REDIS_PASSWORD`, `REDIS_TOKEN`) are generated for you —
you never type them.

> **A note on where keys go.** `deploy.sh` prompts for keys and writes them to
> `.env`; both the app and the `seeders` container read from there. Prefer the
> prompt over passing keys as command-line args — args land in your shell
> history and the process table in plaintext.

---

## If something looks wrong

**Panels stuck on "Temporarily unavailable."** Give the relay 2–3 minutes on
first run. Still stuck? Restart: `./deploy.sh -stop && ./deploy.sh`.

**Market / economic panels stay empty after several minutes.** Those are fed by
the `seeders` container, not the relay — a full seed pass takes 15–20 minutes.
Check progress with the `logs -f seeders` command under [Seeding](#seeding). If
the seed count has stopped climbing, it's likely the climate-bundle hang — see
that section for the one-line fix.

**Seeder log shows lots of `SKIP` / `FAIL`.** Normal. `SKIP` means a key isn't
set or a lock is held; `FAIL (Failed gracefully)` means an upstream is
unreachable from a home IP. Neither stops the pass. Only a `Done:` line with
zero `ok` would be a real problem.

**`intel-archive` keeps stopping, log says `unable to open database file`.**
Its data volume is owned by root, so the archive (which runs as user 1001)
can't create its database. Images from 2026-12-14 on ship `/data` with the
right owner, but a volume created before then keeps the old one. Hand it to
user 1001 once, without running anything as root, then restart:

```bash
V="$(podman volume ls --format '{{.Name}}' | grep intel-archive)"
podman run --rm --user 1001 -v "$V":/data:U quay.io/ryan_nix/worldmonitor:relay-latest true
podman restart "$(podman ps -a --format '{{.Names}}' | grep intel-archive)"
```

**Nothing at localhost:3000.** Check all the containers are up with
`podman ps`. If not, run `./deploy.sh` again and watch for red error text.

**Curious what it's doing?**
`podman compose -f compose.local.yml logs -f worldmonitor` (Ctrl-C stops
watching, not the app).

---

## Intel / AMD (x86-64)

The images are multi-arch, so `podman compose` will pull the right one. The
compose file pins `platform: linux/arm64`; on an x86 machine, remove those five
`platform:` lines (or change them to `linux/amd64`) and it runs natively.
