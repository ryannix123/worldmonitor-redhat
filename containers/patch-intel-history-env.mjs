#!/usr/bin/env node
// Build-time patch: point upstream's intel-history writer and reader at the
// self-hosted archive (containers/intel-archive/) through two variables of
// our own, INTEL_HISTORY_URL and INTEL_HISTORY_SECRET.
//
// Upstream reads CONVEX_SITE_URL for this, but CONVEX_SITE_URL also switches
// on sign-in, entitlements, user preferences and a dozen other features that
// talk to upstream's hosted backend. Setting it would send those to the
// archive. So only these two files learn the new names, with upstream's own
// variables as the fallback:
//
//   scripts/_seed-history.mjs              (seeders, relay)   writer
//   server/_shared/intel-history-client.ts (dashboard API)    reader
//
// Usage: node containers/patch-intel-history-env.mjs writer|reader [...]
// Each named part must apply exactly once, or the build fails.

import { readFileSync, writeFileSync } from 'node:fs';

const MARK = '/* fork: INTEL_HISTORY_URL (containers/patch-intel-history-env.mjs) */';

const PARTS = {
  writer: {
    file: 'scripts/_seed-history.mjs',
    edits: [
      [
        '  const siteUrl = resolveConvexSiteUrl(env);\n  const secret = env.RELAY_SHARED_SECRET ?? \'\';',
        `  ${MARK}\n  const siteUrl = (env.INTEL_HISTORY_URL || '').replace(/\\/+$/, '') || resolveConvexSiteUrl(env);\n  const secret = env.INTEL_HISTORY_SECRET || (env.RELAY_SHARED_SECRET ?? '');`,
      ],
    ],
  },
  reader: {
    file: 'server/_shared/intel-history-client.ts',
    edits: [
      [
        "  const siteUrl = process.env.CONVEX_SITE_URL ?? '';",
        `  ${MARK}\n  const siteUrl = process.env.INTEL_HISTORY_URL || process.env.CONVEX_SITE_URL || '';`,
      ],
      [
        "  const secret = process.env.CONVEX_SERVER_SHARED_SECRET ?? '';",
        "  const secret = process.env.INTEL_HISTORY_SECRET || process.env.CONVEX_SERVER_SHARED_SECRET || '';",
      ],
    ],
  },
};

const wanted = process.argv.slice(2);
if (wanted.length === 0 || wanted.some((p) => !PARTS[p])) {
  console.error(`usage: patch-intel-history-env.mjs ${Object.keys(PARTS).join('|')} [...]`);
  process.exit(2);
}

for (const name of wanted) {
  const { file, edits } = PARTS[name];
  let src = readFileSync(file, 'utf8');
  if (src.includes(MARK)) {
    console.error(`[patch-intel-history] ${file} is already patched`);
    process.exit(1);
  }
  for (const [anchor, replacement] of edits) {
    const count = src.split(anchor).length - 1;
    if (count !== 1) {
      console.error(`[patch-intel-history] ${file}: expected 1 match, found ${count}, for:\n${anchor}\nupstream changed this code; update containers/patch-intel-history-env.mjs`);
      process.exit(1);
    }
    src = src.replace(anchor, replacement);
  }
  writeFileSync(file, src);
  console.log(`[patch-intel-history] ${name}: ${file} reads INTEL_HISTORY_URL / INTEL_HISTORY_SECRET first`);
}
