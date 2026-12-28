// World brief ranking must keep crediting publishers past six. Uses upstream's
// real clusterItems() and scoreImportance(). Fails without
// containers/insights-breadth/patch.mjs. Run from the checkout root:
//   node --test containers/insights-breadth/breadth.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { clusterItems, scoreImportance } = await import(
  pathToFileURL(join(process.cwd(), 'scripts/_clustering.mjs')).href);

const OUTLETS = ['Reuters', 'AP News', 'BBC World', 'Al Jazeera', 'The Guardian', 'NPR',
  'CBS News', 'NBC News', 'France 24', 'DW News', 'CNN', 'ABC News', 'Bloomberg',
  'Sky News', 'Euronews', 'Times of India', 'Japan Times', 'The Hindu', 'Le Monde',
  'El País', 'ANSA', 'Kyodo', 'Yonhap', 'Straits Times', 'Haaretz'];
const TITLE = "Trump says the U.S. has carried out a 'precision strike' on Cuba";

// One story carried by n publishers (identical wire copy, so it clusters).
function story(n, title = TITLE) {
  const items = OUTLETS.slice(0, n).map((source, i) => ({
    title, source, link: `https://example.test/${i}`, pubDate: new Date().toISOString(),
  }));
  const clusters = clusterItems(items);
  assert.equal(clusters.length, 1, `expected one cluster for ${n} copies, got ${clusters.length}`);
  return clusters[0];
}
const score = (n) => scoreImportance(story(n));

test('the 15-publisher Cuba story outscores the same story with 6 publishers', () => {
  assert.ok(score(15) > score(6), `15 publishers scored ${score(15)}, 6 scored ${score(6)}: breadth past 6 counts for nothing (unpatched)`);
});

test('each publisher past six adds 30 points, before multipliers', () => {
  // This title has no multiplier keywords, so the difference is exact.
  assert.equal(Math.round(score(15) - score(6)), 9 * 30);
  assert.equal(Math.round(score(7) - score(6)), 30);
});

test('up to six publishers scores exactly as upstream (12 each)', () => {
  assert.equal(Math.round(score(6) - score(5)), 12);
  assert.equal(Math.round(score(2) - score(1)), 12);
});

test('the bonus stops at 20 publishers', () => {
  assert.equal(Math.round(score(25) - score(20)), 0);
});

test('a 15-publisher story beats a one-publisher story with violence keywords', () => {
  const one = scoreImportance(story(1,
    '8 Lebanese security personnel injured in grenade attack during Hezbollah protests in Beirut'));
  assert.ok(score(15) > one, `15 publishers ${score(15)} vs one publisher with keywords ${one}`);
});
