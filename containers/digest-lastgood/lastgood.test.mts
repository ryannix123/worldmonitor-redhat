// The country brief must find headlines in the last-good digest while the
// main digest key is missing (expired between warms, or a failed or held
// build). Drives the real fetchSharedCountryContext with Redis stubbed.
// Fails without containers/digest-lastgood/patch.mjs. Run from the checkout:
//   NODE_NO_WARNINGS=1 npx tsx --test containers/digest-lastgood/lastgood.test.mts

import { strict as assert } from 'node:assert';
import { after, beforeEach, describe, it } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const UPSTASH = 'https://upstash.test';
const originalFetch = globalThis.fetch;
process.env.UPSTASH_REDIS_REST_URL = UPSTASH;
process.env.UPSTASH_REDIS_REST_TOKEN = 'upstash-token';
delete process.env.VERCEL_ENV;
delete process.env.LOCAL_API_MODE;

const MAIN = 'news:digest:v1:full:en';
const LASTGOOD = 'news:digest:lastgood:v1:full:en';
const digest = (title: string) => ({
  generatedAt: new Date().toISOString(),
  categories: {
    middleeast: {
      items: [{
        title,
        source: 'Reuters',
        link: 'https://www.reuters.com/world/middle-east/iran-fordow-2026-12-15/',
        publishedAt: Date.now() - 30 * 60_000,
        snippet: 'Inspectors reported new centrifuge cascades at the Fordow site.',
      }],
    },
  },
});
const lastGood = (ageMs: number) => ({
  acceptedAt: Date.now() - ageMs, categoryCount: 1, itemCount: 1,
  data: digest('Iran expands uranium enrichment at Fordow, IAEA report says'),
});

let store: Record<string, unknown> = {};
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.origin !== UPSTASH) throw new Error(`unexpected fetch: ${url}`);
  if (url.pathname.startsWith('/get/')) {
    const key = decodeURIComponent(url.pathname.slice(5));
    return Response.json({ result: key in store ? JSON.stringify(store[key]) : null });
  }
  const body = JSON.parse(String(init.body ?? '[]'));
  const commands: unknown[][] = Array.isArray(body[0]) ? body : [body];
  const results = commands.map((c) => ({ result: c[0] === 'SMEMBERS' ? [] : null }));
  return Response.json(Array.isArray(body[0]) ? results : results[0]);
}) as typeof fetch;
after(() => { globalThis.fetch = originalFetch; });

const root = process.cwd();
const { fetchSharedCountryContext } = await import(
  pathToFileURL(join(root, 'server/worldmonitor/intelligence/v1/_country-brief-context.ts')).href);

describe('country brief grounding when the main digest key is missing', () => {
  beforeEach(() => { store = {}; });

  it('uses the last-good digest', async () => {
    store[LASTGOOD] = lastGood(20 * 60_000);
    const ctx = await fetchSharedCountryContext('IR');
    assert.ok(ctx.sources.length > 0, 'no sources: the brief would come back empty (the bug)');
    assert.match(ctx.contextSnapshot, /Fordow/);
  });

  it('uses the last-good digest when the main key holds a failed-build sentinel', async () => {
    store[MAIN] = '__WM_NEG__';
    store[LASTGOOD] = lastGood(20 * 60_000);
    assert.ok((await fetchSharedCountryContext('IR')).sources.length > 0);
  });

  it('prefers the main key when it has a digest', async () => {
    store[MAIN] = digest('Iran and Oman hold talks on Strait of Hormuz shipping security');
    store[LASTGOOD] = lastGood(20 * 60_000);
    assert.match((await fetchSharedCountryContext('IR')).contextSnapshot, /Hormuz/);
  });

  it('does not serve a last-good digest older than 6 hours', async () => {
    store[LASTGOOD] = lastGood(7 * 3_600_000);
    assert.equal((await fetchSharedCountryContext('IR')).sources.length, 0);
  });
});
