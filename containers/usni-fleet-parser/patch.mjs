#!/usr/bin/env node
// Build-time patch: correct strike-group rosters in the USNI Fleet Tracker
// parser (scripts/lib/usni-fleet-parser.cjs), which the relay runs every 6 h.
//
// Upstream treats every "USS Name (HULL)" inside a strike group's <h3>
// section as part of that group, and lets a later carrier mention overwrite
// the group's carrier. In the Dec. 7, 2026 tracker that made Carrier Strike
// Group 10's carrier Theodore Roosevelt (named in a caption and a sentence in
// CSG 10's section) with Bush as an "escort", and gave CSG 9 seventeen
// escorts: its real ones plus the Makin Island ARG and the eleven ships USNI
// lists as independently deployed. Ask and the map repeated it.
//
// parse-article.js (next to this file) replaces usniParseArticle(). Guarded:
// upstream's function must hash to the version this was written against, so
// any upstream change fails the build for a human to review (and drop this
// patch if upstream fixed it). The test in this folder runs after it.
//
// Runs from the upstream source root:
//   node containers/usni-fleet-parser/patch.mjs

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = 'scripts/lib/usni-fleet-parser.cjs';
const UPSTREAM_SHA256 = '95570da72a83fa390903c40890b0aabeff916bb4459eef0b82fce022aaeaaab9';
const here = dirname(fileURLToPath(import.meta.url));
const fail = (msg) => { console.error(`[patch-usni] ${msg}`); process.exit(1); };

const src = readFileSync(FILE, 'utf8');
if (src.includes('fork patch: containers/usni-fleet-parser/patch.mjs')) fail(`${FILE} is already patched`);
const start = src.indexOf('\nfunction usniParseArticle(');
if (start === -1) fail(`usniParseArticle() not found in ${FILE}`);
const end = src.indexOf('\n}\n', start + 1);
if (end === -1) fail('end of usniParseArticle() not found');
const current = src.slice(start + 1, end + 3);
const hash = createHash('sha256').update(current).digest('hex');
if (hash !== UPSTREAM_SHA256) {
  fail(`upstream usniParseArticle() changed (sha256 ${hash}). Check whether upstream fixed ` +
    'strike-group rosters; if so drop this patch, otherwise update parse-article.js and the hash.');
}
const replacement = readFileSync(join(here, 'parse-article.js'), 'utf8');
writeFileSync(FILE, src.slice(0, start + 1) + replacement + src.slice(end + 3));
console.log(`[patch-usni] patched usniParseArticle() in ${FILE}`);
