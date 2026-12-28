// The US Government Cyber feed reaches the generated server catalog (what the
// digest reads) under tech/security, with its outlet profile and provenance
// declaration. Fails without containers/feed-us-gov-cyber/patch.mjs. From the
// checkout root:
//   NODE_NO_WARNINGS=1 node --import tsx --test containers/feed-us-gov-cyber/feed.test.mts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const NAME = 'US Government Cyber';
const { SERVER_NEWS_CATALOG } = await import(pathToFileURL(join(root, 'shared/news-catalog.server.generated.ts')).href);
const { CONFIGURED_SOURCE_PROVENANCE_DECLARATIONS } = await import(pathToFileURL(join(root, 'shared/source-provenance-declarations.ts')).href);

function findPath(node: unknown, path: string[] = []): { path: string[]; feed: { url: string } } | null {
  if (Array.isArray(node)) {
    for (const v of node) {
      if (v && typeof v === 'object' && (v as { name?: string }).name === NAME) return { path, feed: v as { url: string } };
      const hit = findPath(v, path);
      if (hit) return hit;
    }
  } else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      const hit = findPath(v, [...path, k]);
      if (hit) return hit;
    }
  }
  return null;
}

test('the server catalog (what the digest reads) has the feed under tech/security', () => {
  const hit = findPath(SERVER_NEWS_CATALOG);
  assert.ok(hit, 'feed missing from shared/news-catalog.server.generated.ts (unpatched)');
  assert.ok(hit.path.includes('tech') && hit.path.includes('security'), `found under ${hit.path.join('/')}`);
});

test('it is a last-day Google News search for government cyberattacks', () => {
  const { feed } = findPath(SERVER_NEWS_CATALOG)!;
  const url = new URL(feed.url);
  assert.equal(url.hostname, 'news.google.com');
  const q = url.searchParams.get('q') ?? '';
  for (const term of ['cyberattack', 'ransomware', 'state of emergency', 'county', 'governor', 'when:1d']) {
    assert.ok(q.includes(term), `query lacks ${term}`);
  }
  assert.ok(!q.includes('site:'), 'should search all publishers, not one site');
});

test('it has an outlet profile and a provenance declaration, as upstream requires', () => {
  const profiles = JSON.parse(readFileSync(join(root, 'scripts/shared/outlet-profile.json'), 'utf8'));
  assert.equal(profiles[NAME]?.country, 'INTL');
  assert.equal(profiles[NAME]?.ownershipClass, 'unreviewed');
  assert.deepEqual(CONFIGURED_SOURCE_PROVENANCE_DECLARATIONS[NAME], { risk: 'unknown', type: 'unknown' });
});
