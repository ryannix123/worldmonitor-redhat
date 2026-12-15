#!/usr/bin/env node
// Build-time patch: the dashboard API server's fetch wrapper must send a
// Content-Length with fixed-size request bodies.
//
// src-tauri/sidecar/local-api-server.mjs replaces globalThis.fetch with a
// wrapper on node:http's request() that writes the body without a
// Content-Length, so Node sends it chunked. The gateway only applies its
// POST-to-GET compatibility (a POST with a small JSON body served by a GET
// route) when the request carries a numeric Content-Length
// (isPostToGetCompatibleBodySize), so every in-process call that POSTs to a
// GET-only route got HTTP 405 "Method not allowed". Ask's get_country_brief
// (POST to get-country-intel-brief) failed that way on every call. Over real
// HTTP, Node's own fetch sets the header and the same request works.
//
// Guarded: exits 1 if the anchor moved, or 0 if upstream already sets it.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'src-tauri/sidecar/local-api-server.mjs';
const MARK = '/* fork: Content-Length (containers/sidecar-content-length/patch.mjs) */';
const ANCHOR = `      Object.assign(headers, h);
    }
    const pinned = isAllowedPrivateSidecarFetch(url) ? null : pickPinnedAddress(safety.resolvedAddresses);`;
const REPLACEMENT = `      Object.assign(headers, h);
    }
    ${MARK}
    // A fixed-size body gets a Content-Length instead of chunked encoding,
    // as Node's own fetch does; the gateway's POST-to-GET path requires it.
    if (body != null && (typeof body === 'string' || body instanceof Uint8Array)
        && !Object.keys(headers).some((k) => /^(content-length|transfer-encoding)$/i.test(k))) {
      headers['Content-Length'] = String(Buffer.byteLength(body));
    }
    const pinned = isAllowedPrivateSidecarFetch(url) ? null : pickPinnedAddress(safety.resolvedAddresses);`;

const src = readFileSync(FILE, 'utf8');
if (src.includes(MARK)) { console.error(`[patch-content-length] ${FILE} is already patched`); process.exit(1); }
const count = src.split(ANCHOR).length - 1;
if (count !== 1) {
  if (/headers\[['"]Content-Length['"]\]\s*=\s*String\(Buffer\.byteLength\(body\)\)/.test(src)) {
    console.log('[patch-content-length] upstream already sets Content-Length in the fetch wrapper; nothing to do');
    process.exit(0);
  }
  console.error(`[patch-content-length] ${FILE}: expected 1 anchor match, found ${count}; upstream changed the fetch wrapper, update containers/sidecar-content-length/patch.mjs`);
  process.exit(1);
}
writeFileSync(FILE, src.replace(ANCHOR, REPLACEMENT));
console.log('[patch-content-length] the API server fetch wrapper sends Content-Length with fixed-size bodies');
