// Drives the archive with upstream's real reader,
// server/_shared/intel-history-client.ts, after
// `containers/patch-intel-history-env.mjs reader`. The dashboard image build
// runs it from the checkout root:  npx tsx --test containers/intel-archive/reader.test.mts
// A change in upstream's read requests or response parsing fails here.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
// @ts-ignore -- plain ESM next to this file
import { openStore, EMBED_DIMS } from './store.mjs';
// @ts-ignore -- plain ESM next to this file
import { createArchiveServer } from './server.mjs';

const SECRET = 'reader-test-secret-0123';
const T0 = Date.UTC(2026, 11, 1);

function vec(k: number): number[] {
  const v = new Array(EMBED_DIMS).fill(0);
  v[k] = 1;
  return v;
}

describe('upstream reader (server/_shared/intel-history-client.ts) against the archive', () => {
  const store = openStore(':memory:');
  const server = createArchiveServer({ store, secret: SECRET, log: { log() {}, error() {} } });
  let client: any;

  before(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    process.env.INTEL_HISTORY_URL = `http://127.0.0.1:${server.address().port}`;
    process.env.INTEL_HISTORY_SECRET = SECRET;
    delete process.env.CONVEX_SITE_URL;
    delete process.env.CONVEX_SERVER_SHARED_SECRET;
    store.append({
      domain: 'conflict', resource: 'ucdp-events', runId: 'r1',
      records: [1, 2, 3].map((i) => ({
        dedupeKey: `k${i}`, title: `Strike ${i}`, occurredAt: T0 + i * 1000, embedding: vec(i),
        country: i === 2 ? 'IR' : 'IQ', summary: `summary ${i}`, sourceUrl: `https://example.org/${i}`,
      })),
    });
    client = await import(pathToFileURL(join(process.cwd(), 'server/_shared/intel-history-client.ts')).href);
  });
  after(() => { server.close(); store.close(); });

  it('search returns ranked records with the score', async () => {
    const result = await client.intelHistorySearch({ embedding: vec(2), limit: 5 });
    assert.ok(result, 'reader returned null: request or response shape mismatch');
    assert.equal(result.records[0].title, 'Strike 2');
    assert.equal(result.records[0].country, 'IR');
    assert.equal(result.records[0].sourceUrl, 'https://example.org/2');
    assert.ok(result.records[0].score > 0.99);
    assert.equal(typeof result.records[0].id, 'string');
    assert.equal(result.partial, false);
  });

  it('search passes scope and minScore through', async () => {
    const result = await client.intelHistorySearch({ embedding: vec(2), country: 'IQ', limit: 5, minScore: 0.5 });
    assert.deepEqual(result.records, []);
  });

  it('timeline pages newest first with a cursor', async () => {
    const p1 = await client.intelHistoryTimeline({ domain: 'conflict', limit: 2 });
    assert.ok(p1, 'reader returned null: request or response shape mismatch');
    assert.deepEqual(p1.records.map((r: any) => r.title), ['Strike 3', 'Strike 2']);
    assert.ok(p1.nextCursor);
    const p2 = await client.intelHistoryTimeline({ domain: 'conflict', limit: 2, cursor: p1.nextCursor });
    assert.deepEqual(p2.records.map((r: any) => r.title), ['Strike 1']);
    assert.equal(p2.nextCursor, '');
  });

  it('a bad cursor surfaces as the reader\'s validation error', async () => {
    await assert.rejects(client.intelHistoryTimeline({ domain: 'conflict', limit: 2, cursor: 'garbage' }), /cursor|Validation/i);
  });

  it('a wrong secret reads as unavailable (null), as with upstream\'s backend', async () => {
    process.env.INTEL_HISTORY_SECRET = 'wrong';
    try {
      assert.equal(await client.intelHistoryTimeline({ domain: 'conflict', limit: 2 }), null);
    } finally {
      process.env.INTEL_HISTORY_SECRET = SECRET;
    }
  });
});
