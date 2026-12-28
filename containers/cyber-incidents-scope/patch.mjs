#!/usr/bin/env node
// Build-time patch: the Cyber Incidents layer keeps incidents for 14 days and
// also considers health and banking breach stories the topic classifier did
// not label `cyber`.
//
// On 2026-12-27 the Quest Diagnostics breach (2.45 million patients; figures
// in an SEC filing on Dec 18) was not on the layer. Reports from Dec 18-19
// had aged out of the 7-day window, and breach stories about patients or
// bank customers are often labelled health or economic, never reaching the
// seeder (which only reads `threat.category === 'cyber'`). Health and banking
// data matter most to people, and their disclosures trickle out for weeks.
//
// - scripts/seed-cyber-incidents.mjs: window 7 -> 14 days; also read the
//   finance digest; candidates are `cyber` items OR items whose title/snippet
//   pair breach wording with personal, health or financial data. The model
//   step still decides whether each reports an attack on a named victim.
// - src/locales/en.json: the layer's help text says 14 days.
// - shared/cyber-incidents.ts: window 7 -> 14. The map accepts a snapshot
//   only if its windowDays equals this constant, so both files must change
//   together: this patch runs in both image builds.
//
// Guarded: exits 1 if an anchor moved. Run from the checkout root.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const MARK = '/* fork: cyber incidents scope (containers/cyber-incidents-scope/patch.mjs) */';
const fail = (msg) => {
  console.error(`[patch-cyber-incidents-scope] ${msg}; update containers/cyber-incidents-scope/patch.mjs`);
  process.exit(1);
};

const EDITS = {
  'shared/cyber-incidents.ts': [
    ['export const CYBER_INCIDENTS_WINDOW_DAYS = 7;',
     `export const CYBER_INCIDENTS_WINDOW_DAYS = 14; ${MARK}`],
  ],
  // English help text for the layer (other languages keep upstream's wording).
  'src/locales/en.json': [
    ["Organizations and countries reported attacked in the last 7 days, placed on the victim's country.",
     "Organizations and countries reported attacked in the last 14 days, placed on the victim's country."],
    ['Marks each country where an organization was reported attacked in the last 7 days:',
     'Marks each country where an organization was reported attacked in the last 14 days:'],
    ['An incident stays for 7 days after its last report.',
     'An incident stays for 14 days after its last report.'],
  ],
  'scripts/seed-cyber-incidents.mjs': [
    ['export const CYBER_INCIDENTS_WINDOW_DAYS = 7;',
     `export const CYBER_INCIDENTS_WINDOW_DAYS = 14; ${MARK}`],
    ["export const DIGEST_KEYS = ['news:digest:v1:full:en', 'news:digest:v1:tech:en'];",
     `// Banking breach stories land in the finance digest.
export const DIGEST_KEYS = ['news:digest:v1:full:en', 'news:digest:v1:tech:en', 'news:digest:v1:finance:en'];

${MARK}
// A breach of people's health or financial data, whatever topic the
// classifier gave it: breach wording AND a personal/health/financial-data
// word. The model step still decides whether it reports an attack on a victim.
const FORK_BREACH_RE = /\\b(data breach|breach(?:es|ed)?|ransomware|hack(?:ed|ers?|ing)?|cyber ?-?attacks?|leak(?:ed|s)?|exposed|stolen|compromised|unauthori[sz]ed access)\\b/i;
const FORK_PEOPLE_DATA_RE = /\\b(patients?|health ?care|health|medical|hospitals?|clinics?|lab(?:oratory|oratories|s)?|diagnostics?|pharmac(?:y|ies)|insurers?|insurance|banks?|banking|credit unions?|card ?holders?|customers?|account ?holders?|records|personal (?:data|information)|social security|ssns?|pii|hipaa)\\b/i;
export function forkIsPeopleDataBreach(item) {
  const text = \`\${item?.title ?? ''} \${item?.snippet ?? ''}\`;
  return FORK_BREACH_RE.test(text) && FORK_PEOPLE_DATA_RE.test(text);
}`],
    ["    if (item?.threat?.category !== 'cyber') continue;",
     "    if (item?.threat?.category !== 'cyber' && !forkIsPeopleDataBreach(item)) continue; // fork: cyber-incidents-scope"],
  ],
};

let patched = 0;
for (const [file, edits] of Object.entries(EDITS)) {
  if (!existsSync(file)) fail(`${file} not found`);
  let src = readFileSync(file, 'utf8');
  if (src.includes(MARK) || src.includes('in the last 14 days, placed on')) fail(`${file} is already patched`);
  for (const [anchor, replacement] of edits) {
    const n = src.split(anchor).length - 1;
    if (n !== 1) fail(`${file}: expected 1 "${anchor.slice(0, 70)}", found ${n}`);
    src = src.replace(anchor, replacement);
  }
  writeFileSync(file, src);
  patched += 1;
}
console.log(`[patch-cyber-incidents-scope] ${patched} files: 14-day window, health/banking breach candidates, finance digest`);
