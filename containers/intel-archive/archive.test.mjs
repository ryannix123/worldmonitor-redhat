// Tests for the self-hosted intel-history archive.
//
// Run from the root of an upstream checkout that has had
// `containers/patch-intel-history-env.mjs writer` applied (the relay image
// build does this):  node --test containers/intel-archive/archive.test.mjs
//
// The last group drives the archive with upstream's real writer,
// scripts/_seed-history.mjs, so a change in upstream's wire format fails here.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openStore, EMBED_DIMS } from './store.mjs';
import { createArchiveServer } from './server.mjs';

const SECRET = 'test-secret-0123456789';
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1);

// Deterministic unit-ish vectors: axis k gets 1, plus a little of axis k+1.
function vec(k, mix = 0) {
  const v = new Array(EMBED_DIMS).fill(0);
  v[k % EMBED_DIMS] = 1;
  if (mix) v[(k + 1) % EMBED_DIMS] = mix;
  return v;
}

function rec(i, extra = {}) {
  return { dedupeKey: `k${i}`, title: `Event ${i}`, occurredAt: T0 + i * 1000, embedding: vec(i), ...extra };
}

describe('store', () => {
  let clock = T0;
  const store = openStore(':memory:', { now: () => clock });
  after(() => store.close());

  it('appends, dedupes across calls and within a batch, first write wins', () => {
    assert.deepEqual(store.append({ domain: 'conflict', resource: 'ucdp', runId: 'r1', records: [rec(1), rec(2), rec(2)] }),
      { inserted: 2, skipped: 1, retracted: 0 });
    assert.deepEqual(store.append({ domain: 'conflict', resource: 'ucdp', runId: 'r2', records: [rec(1, { title: 'changed' }), rec(3, { country: 'IR' })] }),
      { inserted: 1, skipped: 1, retracted: 0 });
    const page = store.timeline({ domain: 'conflict' });
    assert.equal(page.records.find((r) => r.dedupeKey === 'k1').title, 'Event 1');
  });

  it('timeline is newest first, scoped, paged with a cursor, and rejects a bad cursor', () => {
    store.append({ domain: 'cyber', resource: 'threats', runId: 'r3', records: [4, 5, 6, 7, 8].map((i) => rec(i, { country: 'US' })) });
    const p1 = store.timeline({ domain: 'cyber', limit: 2 });
    assert.deepEqual(p1.records.map((r) => r.dedupeKey), ['k8', 'k7']);
    assert.equal(p1.partial, true);
    const p2 = store.timeline({ domain: 'cyber', limit: 2, cursor: p1.nextCursor });
    assert.deepEqual(p2.records.map((r) => r.dedupeKey), ['k6', 'k5']);
    const p3 = store.timeline({ domain: 'cyber', limit: 2, cursor: p2.nextCursor });
    assert.deepEqual(p3.records.map((r) => r.dedupeKey), ['k4']);
    assert.equal(p3.partial, false);
    assert.equal(p3.nextCursor, '');
    assert.deepEqual(store.timeline({ country: 'IR' }).records.map((r) => r.dedupeKey), ['k3']);
    assert.deepEqual(store.timeline({ domain: 'cyber', from: T0 + 5000, to: T0 + 6000 }).records.map((r) => r.dedupeKey), ['k6', 'k5']);
    assert.deepEqual(store.timeline({ domain: 'cyber', cursor: 'not-a-cursor' }), { error: 'INVALID_CURSOR' });
  });

  it('search ranks by cosine similarity, filters exactly, honours minScore', () => {
    const hits = store.search({ embedding: vec(6, 0.1), limit: 3 });
    assert.equal(hits.records[0].dedupeKey, 'k6');
    assert.ok(hits.records[0]._score > 0.99);
    assert.equal(hits.partial, false);
    assert.deepEqual(store.search({ embedding: vec(6), country: 'IR' }).records.map((r) => r.dedupeKey), ['k3']);
    assert.deepEqual(store.search({ embedding: vec(6), minScore: 0.5 }).records.map((r) => r.dedupeKey), ['k6']);
    assert.deepEqual(store.search({ embedding: vec(6), domain: 'cyber', from: T0 + 7000 }).records.map((r) => r.dedupeKey).sort(), ['k7', 'k8']);
  });

  it('projects records the way upstream does: string id, no null fields', () => {
    const [r] = store.timeline({ country: 'IR' }).records;
    assert.equal(typeof r.id, 'string');
    assert.equal(r.domain, 'conflict');
    assert.equal(r.runId, 'r2');
    assert.equal(r.ingestedAt, T0);
    assert.ok(!('summary' in r) && !('sourceUrl' in r) && !('category' in r));
  });

  it('prunes by ingestion time and drops the vectors too', () => {
    clock = T0 + 200 * DAY;
    store.append({ domain: 'conflict', resource: 'ucdp', runId: 'r4', records: [rec(9)] });
    const { deleted } = store.prune({ retentionDays: 180 });
    assert.equal(deleted, 8);
    assert.deepEqual(store.search({ embedding: vec(6) }).records.map((r) => r.dedupeKey), ['k9']);
    assert.equal(store.stats().records, 1);
  });

  it('reloads vectors from disk', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'intel-archive-'));
    try {
      const a = openStore(join(dir, 'h.db'));
      a.append({ domain: 'd', resource: 'r', runId: 'x', records: [rec(20), rec(21)] });
      a.close();
      const b = openStore(join(dir, 'h.db'));
      assert.equal(b.stats().records, 2);
      assert.equal(b.search({ embedding: vec(21) }).records[0].dedupeKey, 'k21');
      b.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('HTTP routes', () => {
  const store = openStore(':memory:');
  const server = createArchiveServer({ store, secret: SECRET, log: { log() {}, error() {} } });
  let base;
  before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => { server.close(); store.close(); });

  const post = (path, body, headers) => fetch(`${base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const relay = { Authorization: `Bearer ${SECRET}` };
  const internal = { 'x-convex-shared-secret': SECRET };

  it('rejects a wrong or missing secret on every route', async () => {
    for (const [path, h] of [['/relay/intel-history', { Authorization: 'Bearer nope' }], ['/api/internal-intel-search', {}], ['/api/internal-intel-timeline', { 'x-convex-shared-secret': 'nope' }]]) {
      const r = await post(path, {}, h);
      assert.equal(r.status, 401, path);
      assert.deepEqual(await r.json(), { error: 'UNAUTHORIZED' });
    }
    assert.equal((await fetch(`${base}/stats`)).status, 401);
  });

  it('validates appends like upstream', async () => {
    let r = await post('/relay/intel-history', { domain: 'd', resource: 'r', records: [rec(1)] }, relay);
    assert.deepEqual([r.status, await r.json()], [400, { error: 'MISSING_FIELDS', required: ['runId'] }]);
    r = await post('/relay/intel-history', { domain: 'd', resource: 'r', runId: 'x', records: [] }, relay);
    assert.deepEqual(await r.json(), { error: 'MISSING_FIELDS', required: ['records'] });
    r = await post('/relay/intel-history', { domain: 'd', resource: 'r', runId: 'x', records: Array.from({ length: 101 }, (_, i) => rec(i)) }, relay);
    assert.deepEqual(await r.json(), { error: 'TOO_MANY_RECORDS', max: 100, got: 101 });
    r = await post('/relay/intel-history', { domain: 'd', resource: 'r', runId: 'x', records: [rec(1, { sourceUrl: 'javascript:alert(1)' })] }, relay);
    assert.deepEqual(await r.json(), { error: 'INVALID_RECORD', index: 0, reason: 'sourceUrl must be an http(s) URL' });
    r = await post('/relay/intel-history', { domain: 'd', resource: 'r', runId: 'x', records: [{ ...rec(1), embedding: [1, 2] }] }, relay);
    assert.equal((await r.json()).error, 'INVALID_RECORD');
  });

  it('serves search and timeline with upstream status codes', async () => {
    await post('/relay/intel-history', { domain: 'conflict', resource: 'ucdp', runId: 'x', records: [rec(1, { country: 'IR' }), rec(2)] }, relay);
    let r = await post('/api/internal-intel-search', { embedding: vec(1), limit: 5 }, internal);
    const body = await r.json();
    assert.equal(r.status, 200);
    assert.equal(body.records[0].dedupeKey, 'k1');
    assert.equal(body.partial, false);
    r = await post('/api/internal-intel-search', { embedding: [1] }, internal);
    assert.deepEqual([r.status, await r.json()], [400, { error: 'INVALID_EMBEDDING', expectedDimensions: 512 }]);
    r = await post('/api/internal-intel-search', { embedding: vec(1), minScore: 2 }, internal);
    assert.deepEqual(await r.json(), { error: 'INVALID_MIN_SCORE' });
    r = await post('/api/internal-intel-timeline', { limit: 5 }, internal);
    assert.deepEqual([r.status, await r.json()], [400, { error: 'MISSING_SCOPE', required: ['domain', 'country'], mode: 'any_of' }]);
    r = await post('/api/internal-intel-timeline', { country: 'IR', cursor: 'garbage' }, internal);
    assert.deepEqual([r.status, await r.json()], [400, { error: 'INVALID_CURSOR' }]);
    r = await post('/api/internal-intel-timeline', { domain: 'conflict', limit: 1 }, internal);
    const page = await r.json();
    assert.equal(page.records.length, 1);
    assert.equal(typeof page.nextCursor, 'string');
    assert.ok(page.nextCursor.length > 0);
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    assert.equal((await fetch(`${base}/stats`, { headers: internal })).status, 200);
    assert.equal((await post('/api/internal-entitlements', {}, internal)).status, 404);
  });
});

describe('upstream writer (scripts/_seed-history.mjs) against the archive', () => {
  const store = openStore(':memory:');
  const server = createArchiveServer({ store, secret: SECRET, log: { log() {}, error() {} } });
  let env;
  let appendSeedHistory;
  before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    env = {
      INTEL_HISTORY_URL: `http://127.0.0.1:${server.address().port}/`,
      INTEL_HISTORY_SECRET: SECRET,
      OPENROUTER_API_KEY: 'unused-the-test-embeds',
    };
    ({ appendSeedHistory } = await import(pathToFileURL(join(process.cwd(), 'scripts/_seed-history.mjs')).href));
  });
  after(() => { server.close(); store.close(); });

  const deps = () => ({
    env,
    embed: async (texts) => texts.map((_, i) => vec(100 + i)),
    recordCost: async () => false,
    fetchImpl: (...args) => globalThis.fetch(...args),
  });

  it('appends through the patched writer, dedupes a second run, keeps the fields', async () => {
    const records = [
      { dedupeKey: 'ucdp:1', title: 'Clash in Sistan and Baluchestan', summary: '12 deaths', country: 'IR', category: 'state-based', sourceUrl: 'https://ucdp.uu.se/event/1', occurredAt: T0 },
      { dedupeKey: 'ucdp:2', title: 'Second event', occurredAt: T0 + 1000 },
    ];
    const first = await appendSeedHistory({ domain: 'conflict', resource: 'ucdp-events', runId: 'run-1', records }, deps());
    assert.equal(first.inserted, 2);
    assert.equal(first.chunks, 1);
    const second = await appendSeedHistory({ domain: 'conflict', resource: 'ucdp-events', runId: 'run-2', records }, deps());
    assert.deepEqual([second.inserted, second.skipped], [0, 2]);
    const [stored] = store.timeline({ country: 'IR' }).records;
    assert.equal(stored.title, 'Clash in Sistan and Baluchestan');
    assert.equal(stored.summary, '12 deaths');
    assert.equal(stored.sourceUrl, 'https://ucdp.uu.se/event/1');
    assert.equal(stored.runId, 'run-1');
  });

  it('still reports "unconfigured" when neither our nor upstream\'s variables are set', async () => {
    const result = await appendSeedHistory({ domain: 'd', resource: 'r', runId: 'x', records: [rec(1)] }, { ...deps(), env: { OPENROUTER_API_KEY: 'k' } });
    assert.equal(result.skipped, 'unconfigured');
  });
});
