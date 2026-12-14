#!/usr/bin/env node
// Build-time patch: a failing ACLED account must not take down the whole
// Country Instability Index.
//
// server/worldmonitor/intelligence/v1/get-risk-scores.ts fetches ACLED inside
// the CII build. With no ACLED credentials, fetchAcledCached() returns [] and
// the build carries on ("falling back to UCDP only", upstream's own warning).
// With credentials that ACLED now refuses (HTTP 403 since 2026-12-09 on this
// deployment), fetchAcledCached() throws, the build rejects, getRiskScores()
// swallows the error and serves baseline-only scores (every conflict country
// at 60, all components 0) with nothing persisted. Treat an ACLED error like
// "no ACLED data": warn and build from UCDP and the other inputs.
//
// Guarded: exits 1 if the anchor moved, or 0 if upstream already catches it.

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'server/worldmonitor/intelligence/v1/get-risk-scores.ts';
const MARK = '/* fork: ACLED optional (containers/cii-acled/patch.mjs) */';
const ANCHOR = `  const [recent, older] = await Promise.all([
    fetchAcledCached({ eventTypes, startDate: recentWindow.startDate, endDate: recentWindow.endDate, limit: 1000 }),
    fetchAcledCached({ eventTypes, startDate: olderWindow.startDate, endDate: olderWindow.endDate, limit: 1000 }),
  ]);`;
const REPLACEMENT = `  ${MARK}
  const acledUnavailable = (err: unknown) => {
    console.warn('[CII] ACLED fetch failed; building without ACLED (UCDP and other inputs only):', err instanceof Error ? err.message : err);
    return [] as Awaited<ReturnType<typeof fetchAcledCached>>;
  };
  const [recent, older] = await Promise.all([
    fetchAcledCached({ eventTypes, startDate: recentWindow.startDate, endDate: recentWindow.endDate, limit: 1000 }).catch(acledUnavailable),
    fetchAcledCached({ eventTypes, startDate: olderWindow.startDate, endDate: olderWindow.endDate, limit: 1000 }).catch(acledUnavailable),
  ]);`;

let src = readFileSync(FILE, 'utf8');
if (src.includes(MARK)) { console.error(`[patch-cii-acled] ${FILE} is already patched`); process.exit(1); }
const count = src.split(ANCHOR).length - 1;
if (count !== 1) {
  if (/fetchAcledCached\([^)]*\)\s*\.catch\(/.test(src)) {
    console.log('[patch-cii-acled] upstream already catches ACLED errors in the CII build; nothing to do');
    process.exit(0);
  }
  console.error(`[patch-cii-acled] ${FILE}: expected 1 anchor match, found ${count}; upstream changed fetchACLEDEvents, update containers/cii-acled/patch.mjs`);
  process.exit(1);
}
writeFileSync(FILE, src.replace(ANCHOR, REPLACEMENT));
console.log('[patch-cii-acled] CII build treats an ACLED error as no ACLED data');
