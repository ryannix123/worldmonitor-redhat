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
# rebuild it with a 30 s limit -- shorter than a cold build of ~955 feeds here
# (DIGEST_RESPONSE_LIMIT_MS allows 75 s). Each timeout re-served the previous
# brief, so the panel froze for two weeks in Nov 2026. Rebuilding every 10 min
# keeps the digest present; feeds are cached per feed, and the build calls no
# LLM, so it costs no tokens.
(
  while true; do
    node -e 'fetch(process.env.API_BASE_URL + "/api/news/v1/list-feed-digest?variant=full&lang=en", { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36", "Origin": "https://worldmonitor.app", "X-WorldMonitor-Key": process.env.WORLDMONITOR_RELAY_KEY || "" }, signal: AbortSignal.timeout(150000) }).then(function (r) { if (!r.ok) console.log("[digest-warm] HTTP " + r.status); return r.arrayBuffer(); }).catch(function (e) { console.log("[digest-warm] " + e.message); })'
    sleep 600
  done
) &
echo "[seeders] digest warmer started (every 10 min)"
while true; do
  echo "[seeders] starting pass at $(date -u +%FT%TZ)"
  sh scripts/run-seeders.sh || echo "[seeders] pass exited non-zero (per-seeder SKIP/FAIL is expected)"
  echo "[seeders] pass complete; sleeping 1h"
  sleep 3600
done
