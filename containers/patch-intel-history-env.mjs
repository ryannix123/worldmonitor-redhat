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
//   src-tauri/sidecar/local-api-server.mjs (dashboard API)    sidecar
//
// The sidecar part: the dashboard's API server wraps fetch in an SSRF guard
// that refuses private and unresolvable hosts, so the reader's calls to
// http://intel-archive:8080 failed with "SSRF blocked: Could not resolve
// hostname". In Docker mode upstream trusts the exact configured origin of
// its own internal services (UPSTASH_REDIS_REST_URL, WS_RELAY_URL,
// LLM_API_URL, OLLAMA_API_URL); INTEL_HISTORY_URL joins that list the same
// way: only the origin from the server's own environment, never one from a
// request.
//
// Usage: node containers/patch-intel-history-env.mjs writer|reader|sidecar [...]
// Each named part must apply exactly once, or the build fails.

import { readFileSync, writeFileSync } from 'node:fs';

const MARK = '/* fork: INTEL_HISTORY_URL (containers/patch-intel-history-env.mjs) */';

const PARTS = {
  writer: {
    file: 'scripts/_seed-history.mjs',
    note: 'reads INTEL_HISTORY_URL / INTEL_HISTORY_SECRET first',
    edits: [
      [
        '  const siteUrl = resolveConvexSiteUrl(env);\n  const secret = env.RELAY_SHARED_SECRET ?? \'\';',
        `  ${MARK}\n  const siteUrl = (env.INTEL_HISTORY_URL || '').replace(/\\/+$/, '') || resolveConvexSiteUrl(env);\n  const secret = env.INTEL_HISTORY_SECRET || (env.RELAY_SHARED_SECRET ?? '');`,
      ],
    ],
  },
  reader: {
    file: 'server/_shared/intel-history-client.ts',
    note: 'reads INTEL_HISTORY_URL / INTEL_HISTORY_SECRET first',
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
  sidecar: {
    file: 'src-tauri/sidecar/local-api-server.mjs',
    note: "trusts the configured INTEL_HISTORY_URL origin in its SSRF guard (Docker mode)",
    edits: [
      [
        "        for (const envKey of ['LLM_API_URL', 'OLLAMA_API_URL']) {\n          addConfiguredPrivateOrigin(envKey, 'LLM calls will be SSRF-blocked');\n        }\n",
        "        for (const envKey of ['LLM_API_URL', 'OLLAMA_API_URL']) {\n          addConfiguredPrivateOrigin(envKey, 'LLM calls will be SSRF-blocked');\n        }\n\n        // " + MARK + "\n        // The self-hosted intel-history archive (containers/intel-archive/).\n        addConfiguredPrivateOrigin('INTEL_HISTORY_URL', 'intel-history reads will be SSRF-blocked');\n",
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
  const { file, edits, note } = PARTS[name];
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
  console.log(`[patch-intel-history] ${name}: ${file} ${note}`);
}
