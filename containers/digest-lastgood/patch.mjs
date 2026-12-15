#!/usr/bin/env node
// Build-time patch: readers of the news digest fall back to its last-good
// snapshot while the main key is missing.
//
// The main digest key (news:digest:v1:full:en) lives 15 minutes and is only
// rebuilt when something asks for it after it expires. The digest-warmer runs
// every 10 minutes, so the key is missing for minutes at a time on every
// cycle, and longer when a build fails or the acceptance gate holds one back.
// The digest endpoint covers those gaps from the last-good snapshot
// (news:digest:lastgood:v1:full:en, served up to 6 hours old), but two
// readers go to the main key directly and see nothing:
//   - the country brief (_country-brief-context.ts): no headlines means no
//     brief, so Ask's get_country_brief came back with brief: "";
//   - the dashboard chat analyst's headline search (chat-analyst-context.ts).
// This adds a helper that reads the main key and, when it holds no digest,
// returns the last-good snapshot under upstream's own 6-hour serving rule
// (classifyStaleSnapshot), and points both readers at it.
//
// Guarded: exits 1 if an anchor moved.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const MARK = '/* fork: digest last-good (containers/digest-lastgood/patch.mjs) */';
const HELPER = 'server/worldmonitor/news/v1/_fork-digest-or-lastgood.ts';
const HELPER_SRC = `${MARK}
// The main digest key, or its last-good snapshot while the key is missing
// (expired between warms, failed build, or a build held by the acceptance
// gate). Same 6-hour serving rule as the digest endpoint.
import { classifyStaleSnapshot, lastGoodKey } from './_lastgood';
import { readAcceptedSnapshot } from './_lastgood-store';

// readMain is the reader's own original read of the main key.
export async function readDigestOrLastGood(
  readMain: () => Promise<unknown | null>,
  variant = 'full',
  lang = 'en',
): Promise<unknown | null> {
  const digest = await readMain();
  // A miss is null; a failed or held build leaves a string sentinel.
  if (digest && typeof digest === 'object') return digest;
  try {
    const { snapshot } = await readAcceptedSnapshot(variant, lang);
    if (snapshot && classifyStaleSnapshot(snapshot, Date.now()).serve) {
      console.log(\`[digest-fallback] main key empty; using last-good \${lastGoodKey(variant, lang)}\`);
      return snapshot.data;
    }
  } catch {
    // Fall through: the reader treats this as "no digest", as before.
  }
  return null;
}
`;

const READERS = [
  'server/worldmonitor/intelligence/v1/_country-brief-context.ts',
  'server/worldmonitor/intelligence/v1/chat-analyst-context.ts',
];
const CALL = 'getCachedJson(DIGEST_KEY_EN, true)';

function fail(msg) {
  console.error(`[patch-digest-lastgood] ${msg}; update containers/digest-lastgood/patch.mjs`);
  process.exit(1);
}

if (existsSync(HELPER)) fail(`${HELPER} already exists`);
const edits = READERS.map((file) => {
  const src = readFileSync(file, 'utf8');
  if (src.includes('readDigestOrLastGood')) fail(`${file} is already patched`);
  const calls = src.split(CALL).length - 1;
  if (calls !== 1) fail(`${file}: expected 1 "${CALL}", found ${calls}`);
  const at = src.search(/^import /m);
  if (at < 0) fail(`${file}: no import block`);
  const out = src.slice(0, at)
    + `import { readDigestOrLastGood } from '../../news/v1/_fork-digest-or-lastgood'; ${MARK}\n`
    + src.slice(at).replace(CALL, `readDigestOrLastGood(() => ${CALL}, 'full', 'en')`);
  return [file, out];
});
writeFileSync(HELPER, HELPER_SRC);
for (const [file, out] of edits) writeFileSync(file, out);
console.log('[patch-digest-lastgood] country brief and chat analyst fall back to the last-good digest');
