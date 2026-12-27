// Loaded before the relay with `node --import` (Containerfile.ubi10-relay CMD):
// wait until Redis answers through redis-rest, then let scripts/ais-relay.cjs
// start. Node finishes this module's top-level await before the main script.
//
// The relay seeds its feeds (USNI fleet, satellites, ...) as soon as it starts
// and writes them through redis-rest. Started before redis-rest was ready (a
// fresh deploy, --wake, a pod moved to another node), every boot write failed
// ("32 vessels ... (redis: FAIL)") and each feed stayed empty until its next
// cycle: 6 h for the fleet, 2 h for satellites. One place for OpenShift, the
// Podman compose and the NUC, which all run the image's CMD.
//
// Gives up after WAIT_REDIS_MAX_SECONDS (default 75) and starts the relay
// anyway, as before. Keep it under the liveness probe's patience: OpenShift
// restarts the relay about 90 s in when port 3004 isn't listening yet. Nothing to wait for when UPSTASH_REDIS_REST_URL is unset.

const url = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const token = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const maxSeconds = Number(process.env.WAIT_REDIS_MAX_SECONDS ?? 75);
const everyMs = Number(process.env.WAIT_REDIS_INTERVAL_MS ?? 2000);

async function redisAnswers() {
  try {
    // The same call the relay makes; {"result": ...} means redis-rest is up
    // and reached Redis (a 401 or a Redis error is not ready).
    const res = await fetch(`${url}/get/wm%3Aboot-probe`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return `HTTP ${res.status}`;
    const body = await res.json().catch(() => null);
    return body && 'result' in body ? true : 'unexpected reply';
  } catch (err) {
    return err.cause?.code || err.cause?.message || err.message || String(err);
  }
}

if (url && maxSeconds > 0) {
  const started = Date.now();
  let last = await redisAnswers();
  if (last !== true) {
    console.log(`[wait-redis] Waiting for Redis at ${url} (${last}) before starting the relay`);
    while (last !== true && Date.now() - started < maxSeconds * 1000) {
      await new Promise((resolve) => setTimeout(resolve, everyMs));
      last = await redisAnswers();
    }
    const secs = Math.round((Date.now() - started) / 1000);
    console.log(last === true
      ? `[wait-redis] Redis ready after ${secs}s`
      : `[wait-redis] Redis still not answering after ${secs}s (${last}); starting the relay anyway`);
  }
}
