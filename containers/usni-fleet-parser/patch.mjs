#!/usr/bin/env node
// Build-time patch for the USNI Fleet Tracker parser
// (scripts/lib/usni-fleet-parser.cjs), which the relay runs every 6 h.
//
// usniParseArticle() (parse-article.js): upstream counted every
// "USS Name (HULL)" in a strike group's <h3> section as a member and let a
// later carrier mention replace the group's carrier. On Dec. 7, 2026 that
// put Theodore Roosevelt at the head of CSG 10 with Bush as an escort, and
// gave CSG 9 seventeen escorts (the Makin Island ARG and USNI's independently
// deployed ships). Now: carrier from the heading or the first one listed,
// members from the roster markup only, roster ends at the independently
// deployed list, vessel strikeGroup from membership.
//
// It also builds the amphibious ready groups, which USNI describes in prose
// rather than under an <h3> (so upstream had none): one group per ARG named
// after a ship in the report, amphibious ships only, with the embarked Marine
// Expeditionary Unit in the name ("Boxer Amphibious Ready Group / 11th Marine
// Expeditionary Unit"), since the strike-group record has no field for it.
//
// A ship's activityDescription is its own sentence from the report (photo
// captions only as a fallback), not the first 200 characters of its region's
// section, which was usually a caption about another ship. Ships written
// "USS<em> Name</em>" (no space before the tag) are no longer dropped.
//
// usniDetectStatus() (detect-status.js): "homeported in X" made every ship
// "in-port", carriers at sea included.
//
// Each function is guarded by a sha256 of the upstream version it replaces,
// so an upstream change fails the build for a human to review (and drop the
// part upstream fixed). dec7.test.mjs runs after it in the relay build.
//
// Runs from the upstream source root: node containers/usni-fleet-parser/patch.mjs

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = 'scripts/lib/usni-fleet-parser.cjs';
const MARK = 'fork patch: containers/usni-fleet-parser/patch.mjs';
const PARTS = [
  { fn: 'usniParseArticle', file: 'parse-article.js', sha256: '95570da72a83fa390903c40890b0aabeff916bb4459eef0b82fce022aaeaaab9' },
  { fn: 'usniDetectStatus', file: 'detect-status.js', sha256: '6a33fdabb6bba3384a5415cce4b6e825844df83381223fd273d99bc3ef93713b' },
];
const here = dirname(fileURLToPath(import.meta.url));
const fail = (msg) => { console.error(`[patch-usni] ${msg}`); process.exit(1); };

let src = readFileSync(FILE, 'utf8');
if (src.includes(MARK)) fail(`${FILE} is already patched`);
for (const { fn, file, sha256 } of PARTS) {
  const start = src.indexOf(`\nfunction ${fn}(`);
  if (start === -1) fail(`${fn}() not found in ${FILE}`);
  const end = src.indexOf('\n}\n', start + 1);
  if (end === -1) fail(`end of ${fn}() not found`);
  const current = src.slice(start + 1, end + 3);
  const hash = createHash('sha256').update(current).digest('hex');
  if (hash !== sha256) {
    fail(`upstream ${fn}() changed (sha256 ${hash}). Check whether upstream fixed it; ` +
      `if so drop ${file}, otherwise update it and the hash.`);
  }
  src = src.slice(0, start + 1) + readFileSync(join(here, file), 'utf8') + src.slice(end + 3);
  console.log(`[patch-usni] replaced ${fn}()`);
}
writeFileSync(FILE, src);
