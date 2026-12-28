#!/usr/bin/env node
// Build-time patch: in the world brief's story ranking, keep crediting
// publishers past six.
//
// scoreImportance() in scripts/_clustering.mjs (used by seed-insights to pick
// the world brief's top stories) gives 12 points per publisher, capped at 6
// publishers (72 points). Title keywords and the digest's own score add
// hundreds, so breadth barely counts. On 2026-12-28 the US strikes on Cuba
// had a 15-publisher story that ranked 17th, behind single-publisher items
// and an opinion blog, and the brief never mentioned Cuba. For a crisis-
// monitoring wall, an event carried by many independent publishers is the
// event: past 6, each publisher adds PER_PUBLISHER points, up to MAX_PUBLISHERS.
// At 15 publishers that is +270, enough to lead the brief; at 6 or fewer
// nothing changes.
//
// Guarded: exits 1 if the anchor moved.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'scripts/_clustering.mjs';
const MARK = '/* fork: insights breadth (containers/insights-breadth/patch.mjs) */';
const ANCHOR = '  score += Math.min(publishersN, 6) * 12;\n';
const REPLACEMENT = `${ANCHOR}  ${MARK}
  // Past upstream's cap of 6, each further publisher still counts (30 points,
  // up to 20 publishers): breadth of coverage is the strongest sign of a
  // major event. Applied before the multipliers below, like the line above.
  if (publishersN > 6) score += (Math.min(publishersN, 20) - 6) * 30;
`;

const src = readFileSync(FILE, 'utf8');
if (src.includes(MARK)) { console.error(`[patch-insights-breadth] ${FILE} is already patched`); process.exit(1); }
const count = src.split(ANCHOR).length - 1;
if (count !== 1) {
  console.error(`[patch-insights-breadth] ${FILE}: expected 1 "${ANCHOR.trim()}", found ${count}; upstream changed scoreImportance(), update containers/insights-breadth/patch.mjs`);
  process.exit(1);
}
writeFileSync(FILE, src.replace(ANCHOR, REPLACEMENT));
console.log('[patch-insights-breadth] scoreImportance credits publishers past 6 (30 each, up to 20)');
