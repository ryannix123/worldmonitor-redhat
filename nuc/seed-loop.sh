#!/bin/sh
# Seed loop for the `seeders` container — verbatim from podman/compose.local.yml.
cd /app || exit 1
if [ -f /app/srh-compat-shim.cjs ]; then
  export NODE_OPTIONS="--require /app/srh-compat-shim.cjs"
  echo "[seeders] SRH shim preloaded"
else
  echo "[seeders] WARN: /app/srh-compat-shim.cjs absent - running without it"
fi
# --- keep the English news digest warm ----------------------------------------
# The app keeps the built digest in Redis for only 15 minutes, and nothing on a
# self-hosted box rebuilds it except an open dashboard tab. seed-insights (the
# AI Insights "World Brief") needs it, and when it's missing asks the app to
# rebuild it with a 30 s limit -- shorter than a cold build of ~955 feeds here.
# Each timeout re-served the previous brief, so the panel froze for two weeks
# in Nov 2026. Building it now and every 10 min after keeps it present; feeds
# Tech and finance too: the Cyber Incidents seeder reads them (security feeds,
# banking breaches); with only `full` built, neither existed without an open
# Tech or Finance tab. The three build in parallel.
# are cached per feed, and the build calls no LLM, so it costs no tokens.
warm_digest() {
  node -e '["full", "tech", "finance"].forEach(function (v) { fetch(process.env.API_BASE_URL + "/api/news/v1/list-feed-digest?lang=en&variant=" + v, { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36", "Origin": "https://worldmonitor.app", "X-WorldMonitor-Key": process.env.WORLDMONITOR_RELAY_KEY || "" }, signal: AbortSignal.timeout(150000) }).then(function (r) { if (!r.ok) console.log("[digest-warm] " + v + " HTTP " + r.status); return r.arrayBuffer(); }).catch(function (e) { console.log("[digest-warm] " + v + " " + e.message); }); })'
}
echo "[seeders] building the news digest before the first pass"
warm_digest
# Military feeds every 10 min, as upstream runs them: seed-military-flights
# writes military:flights:v1 with a 10-minute TTL and seed-military-cii (the
# CII's Mil. Activity input) reads it. Run hourly, the pair never lined up.
military_seed() {
  for s in seed-military-flights seed-military-cii; do
    timeout -k 15 240 node "scripts/$s.mjs" > /tmp/$s.log 2>&1 || { echo "[military] $s failed:"; tail -3 /tmp/$s.log; }
  done
}
(
  while true; do
    sleep 600
    warm_digest
    military_seed
  done
) &
echo "[seeders] digest warmer and military feeds started (every 10 min)"

# --- priority pass, once at start-up -------------------------------------------
# run-seeders.sh goes alphabetically through ~150 seeders, so on a fresh start
# the World view's panels (Live Intelligence, Force Posture, Escalation
# Monitor, AI Insights...) waited 20-30 min behind economic reference feeds.
# These go first: the panels' inputs, then AI Insights and Escalation Monitor,
# which are built from them, then the market tickers (well under a second
# each). Each gets 120 s at most; one without its API key just reports SKIP.
# The full pass below runs them again in their normal place. Override the
# list with SEED_PRIORITY="seed-a seed-b ...", or SEED_PRIORITY=none.
PRIORITY_SEEDERS="${SEED_PRIORITY:-seed-security-advisories seed-ucdp-events seed-unrest-events seed-gdelt-bulk-materializer seed-cross-strait-activity seed-military-flights seed-earthquakes seed-internet-outages seed-natural-events seed-weather-alerts seed-cyber-threats seed-insights seed-correlation seed-market-quotes seed-market-breadth seed-fear-greed seed-earnings-calendar seed-economic-calendar seed-sector-heatmap seed-commodity-quotes seed-crypto-quotes}"
priority_pass() {
  [ "$PRIORITY_SEEDERS" = "none" ] && return 0
  echo "[seeders] priority pass: $PRIORITY_SEEDERS"
  for s in $PRIORITY_SEEDERS; do
    if [ ! -f "scripts/$s.mjs" ]; then
      echo "→ [priority] $s.mjs ... SKIP (not in this image)"
      continue
    fi
    out="$(timeout -k 10 120 node "scripts/$s.mjs" 2>&1)"
    rc=$?
    last="$(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | tail -n 1)"
    if [ "$rc" -eq 124 ]; then
      echo "→ [priority] $s.mjs ... TIMEOUT (120s)"
    elif printf '%s' "$last" | grep -qi 'skip\|not set\|missing.*key\|not found'; then
      echo "→ [priority] $s.mjs ... SKIP ($last)"
    elif [ "$rc" -eq 0 ]; then
      echo "→ [priority] $s.mjs ... OK"
    else
      echo "→ [priority] $s.mjs ... FAIL ($last)"
    fi
  done
  echo "[seeders] priority pass done"
}
priority_pass
while true; do
  echo "[seeders] starting pass at $(date -u +%FT%TZ)"
  sh scripts/run-seeders.sh || echo "[seeders] pass exited non-zero (per-seeder SKIP/FAIL is expected)"
  echo "[seeders] pass complete; sleeping 1h"
  sleep 3600
done
