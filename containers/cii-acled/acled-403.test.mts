// A configured ACLED account that ACLED refuses (HTTP 403) must not take down
// the Country Instability Index. Before containers/cii-acled/patch.mjs
// the build rejected and getRiskScores() served baseline-only scores with
// degraded=true and nothing published (2026-12-11 to 12-13 on the Sandbox).
// Drives upstream's real handler with Redis stubbed at the HTTP level, as
// upstream's own tests/risk-scores-failed-read.test.mts does.
// Run from the checkout root after the patch (the dashboard build does):
//   npx tsx --test containers/cii-acled/acled-403.test.mts

import { strict as assert } from 'node:assert';
import { after, describe, it } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const UPSTASH = 'https://upstash.test';
const originalFetch = globalThis.fetch;
const originalWarn = console.warn;
process.env.UPSTASH_REDIS_REST_URL = UPSTASH;
process.env.UPSTASH_REDIS_REST_TOKEN = 'upstash-token';
delete process.env.VERCEL_ENV;
delete process.env.LOCAL_API_MODE;
delete process.env.ACLED_EMAIL;
delete process.env.ACLED_PASSWORD;
process.env.ACLED_ACCESS_TOKEN = 'acled-token-acled-refuses';

const root = process.cwd();
const { getRiskScores } = await import(pathToFileURL(join(root, 'server/worldmonitor/intelligence/v1/get-risk-scores.ts')).href);
const { CII_FORMULA_VERSION } = await import(pathToFileURL(join(root, 'server/worldmonitor/intelligence/v1/_risk-config.ts')).href);

const STALE_KEY = `risk:scores:sebuf:stale:${CII_FORMULA_VERSION}`;
const SEED_META_KEY = 'seed-meta:intelligence:risk-scores';
const writes: string[] = [];
const warnings: string[] = [];
let acledCalls = 0;

globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname === 'acleddata.com') {
    acledCalls += 1;
    return new Response('Forbidden', { status: 403 });
  }
  if (url.origin !== UPSTASH) throw new Error(`unexpected fetch: ${url}`);
  if (url.pathname.startsWith('/get/')) return Response.json({ result: null });
  const body = JSON.parse(String(init.body ?? '[]'));
  const commands: unknown[][] = Array.isArray(body[0]) ? body : [body];
  for (const command of commands) if (command[0] === 'SET') writes.push(String(command[1]));
  return Response.json(Array.isArray(body[0]) ? commands.map(() => ({ result: 'OK' })) : { result: 'OK' });
}) as typeof fetch;
console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
after(() => { globalThis.fetch = originalFetch; console.warn = originalWarn; });

describe('CII build when ACLED answers 403', () => {
  it('builds and publishes from the other inputs instead of serving the degraded baseline', async () => {
    const response = await getRiskScores({} as never, {} as never);
    assert.ok(acledCalls > 0, 'the test must actually exercise the ACLED API path');
    assert.equal(response.degraded, false, 'degraded=true means the build rejected (the bug)');
    assert.equal(response.stale, false);
    assert.ok(response.ciiScores.length > 0);
    assert.ok(writes.includes(STALE_KEY), `stale fallback not published; wrote: ${writes.join(', ')}`);
    assert.ok(writes.includes(SEED_META_KEY), 'seed-meta not published');
    assert.ok(warnings.some((w) => w.includes('ACLED fetch failed')), 'the ACLED failure should be logged');
  });
});
