#!/usr/bin/env node
// Build-time patch: add a news feed for US state and local government
// cyberattacks.
//
// On 2026-12-28 Wyoming's governor declared a state of emergency over
// cyberattacks on state systems. For about five hours only Wyoming outlets
// (Wyoming Public Media, Cowboy State Daily, WyoFile...) and USA Today had it,
// none of them World Monitor feeds, so neither the digest, the Cyber Incidents
// layer nor Ask knew. State and local government attacks surface in local news
// first. This adds one Google News keyword search across all publishers, the
// pattern upstream already uses for 167 feeds ("Sahel Crisis", "AI News"...),
// in the tech edition's security category, which the Cyber Incidents seeder
// reads.
//
// Registers it the way upstream requires for a new feed (their catalog and
// source tests pass with these edits):
//   1. scripts/shared/news-catalog.json: the feed, after the last security feed;
//   2. scripts/shared/outlet-profile.json: keyword-search profile (INTL,
//      unreviewed, as upstream requires for feeds without site:);
//   3. the docs inventory row (upstream's docs test);
//   4. regenerate the catalogs and the provenance declarations with upstream's
//      own generators (the new feed is declared 'unknown', like Sahel Crisis).
//
// Guarded: exits 1 if the catalog or profile layout moved, or the name exists.
// Run from the checkout root (needs tsx, which both builders have).

import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

export const FEED_NAME = 'US Government Cyber';
const QUERY = '(cyberattack OR ransomware OR "cyber attack" OR "cyber incident" OR "data breach") '
  + '(state OR county OR city OR governor OR "state of emergency" OR "school district") when:1d';
export const FEED_URL = `https://news.google.com/rss/search?q=${encodeURIComponent(QUERY)}&hl=en-US&gl=US&ceid=US:en`;
const EDITION = 'tech';
const CATEGORY = 'security';

const CATALOG = 'scripts/shared/news-catalog.json';
const PROFILES = 'scripts/shared/outlet-profile.json';
const GENERATORS = ['scripts/generate-browser-news-catalog.mjs', 'scripts/generate-source-provenance-declarations.mjs'];

const fail = (msg) => {
  console.error(`[patch-feed-us-gov-cyber] ${msg}; update containers/feed-us-gov-cyber/patch.mjs`);
  process.exit(1);
};

// 1. Catalog entry.
const catalog = JSON.parse(readFileSync(CATALOG, 'utf8'));
if (!Array.isArray(catalog.feeds)) fail(`${CATALOG}: no feeds array`);
if (catalog.feeds.some((f) => f?.name === FEED_NAME)) fail(`${CATALOG}: "${FEED_NAME}" already exists`);
const orders = catalog.feeds.flatMap((f) => (f.placements || [])
  .filter((p) => p.edition === EDITION && p.category === CATEGORY)
  .flatMap((p) => [p.serverOrder, p.browserOrder]))
  .filter((n) => Number.isFinite(n));
if (orders.length === 0) fail(`${CATALOG}: no ${EDITION}/${CATEGORY} feeds to place it after`);
const order = Math.max(...orders) + 1;
catalog.feeds.push({
  name: FEED_NAME,
  url: FEED_URL,
  placements: [{ edition: EDITION, category: CATEGORY, serverOrder: order, browserOrder: order }],
});
writeFileSync(CATALOG, `${JSON.stringify(catalog, null, 2)}\n`);

// 2. Outlet profile (upstream: a keyword search without site: is INTL + unreviewed).
const profiles = JSON.parse(readFileSync(PROFILES, 'utf8'));
if (typeof profiles !== 'object' || !profiles['Sahel Crisis']) fail(`${PROFILES}: layout changed`);
if (profiles[FEED_NAME]) fail(`${PROFILES}: "${FEED_NAME}" already exists`);
profiles[FEED_NAME] = {
  country: 'INTL',
  audience: 'international',
  language: 'en',
  ownershipClass: 'unreviewed',
  note: 'Google News keyword search aggregating many publishers; no single owner. US state and local government cyberattacks (fork: containers/feed-us-gov-cyber).',
};
writeFileSync(PROFILES, `${JSON.stringify(profiles, null, 2)}\n`);

// Docs inventory row (upstream's docs test checks it; nothing at runtime reads
// it, so a changed layout only warns).
const DOCS = 'docs/data-sources/news-and-feed-aggregation.mdx';
try {
  const docs = readFileSync(DOCS, 'utf8');
  const row = docs.split('\n').findIndex((l) => l.startsWith(`| \`${EDITION}\` | \`${CATEGORY}\` |`) && l.endsWith(' |'));
  if (row === -1) throw new Error('row not found');
  const lines = docs.split('\n');
  lines[row] = `${lines[row].slice(0, -2)}; ${FEED_NAME} |`;
  writeFileSync(DOCS, lines.join('\n'));
} catch (err) {
  console.warn(`[patch-feed-us-gov-cyber] docs row not updated (${err.message}); runtime unaffected`);
}

// 3. Upstream's generators.
for (const script of GENERATORS) {
  execFileSync(process.execPath, ['--import', 'tsx', script], {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
  });
}
console.log(`[patch-feed-us-gov-cyber] added "${FEED_NAME}" to ${EDITION}/${CATEGORY} (order ${order}), regenerated catalogs and provenance`);
