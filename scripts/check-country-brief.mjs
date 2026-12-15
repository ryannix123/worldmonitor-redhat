// Run inside the dashboard container by scripts/check-country-brief.sh (do not paste).
// Why is a country brief empty? Shows (1) the news digest the brief reads its
// headlines from: main key, last-good snapshot, and headlines naming the
// country, then (2) calls the brief like Ask does and times it. A fast empty
// answer means it stopped before the AI (no usable headlines, or an error the
// handler swallows); a slow empty answer means the AI ran and its draft was
// rejected. Prints no keys or tokens.

const CC = (process.env.CC || 'IR').toUpperCase();
const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(CC) || CC;
// RHEL's nodejs24 without nodejs24-full-i18n echoes the code here, and so does
// upstream's countryMentionTerms: headlines then match on demonyms only.
const noIcu = name.toUpperCase() === CC;
if (noIcu) console.log(`WARNING: Node in this container has no region names (${CC} -> ${name}); country matching is broken (see Containerfile [full-icu]).`);
const words = [...(noIcu ? [] : [name.toLowerCase()]), ...(process.env.TERMS || '').toLowerCase().split(',').filter(Boolean)];

async function redisGet(key) {
  const res = await fetch(`${process.env.UPSTASH_REDIS_REST_URL}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}` },
    signal: AbortSignal.timeout(5_000),
  });
  const { result } = await res.json();
  if (result == null) return null;
  try { return JSON.parse(result); } catch { return result; }
}
function items(digest) {
  if (!digest || typeof digest !== 'object') return [];
  return Object.values(digest.categories || {}).flatMap((c) => c.items || []).filter((i) => i && i.title);
}
function describe(label, digest) {
  if (digest == null) return console.log(`${label}: missing`);
  if (typeof digest === 'string') return console.log(`${label}: placeholder "${digest}" (failed or held build)`);
  const all = items(digest);
  const hits = all.filter((i) => words.some((w) => `${i.title} ${i.snippet || ''}`.toLowerCase().includes(w)));
  console.log(`${label}: ${all.length} headlines, ${hits.length} mention ${words.join('/')}`);
  return hits;
}

console.log(`== digest (country ${CC}, ${name})`);
const main = await redisGet('news:digest:v1:full:en');
const hits = describe('main key', main) || [];
const lg = await redisGet('news:digest:lastgood:v1:full:en');
if (lg && typeof lg === 'object' && lg.data) {
  console.log(`last-good: accepted ${Math.round((Date.now() - lg.acceptedAt) / 60000)} min ago`);
  if (!hits.length) describe('last-good', lg.data);
} else console.log('last-good: missing');
for (const i of hits.slice(0, 15)) console.log(`  - ${String(i.title).slice(0, 140)}`);

console.log('== brief');
const key = (process.env.WORLDMONITOR_VALID_KEYS || '').split(',')[0].trim();
const started = Date.now();
const res = await fetch('http://127.0.0.1:8080/api/intelligence/v1/get-country-intel-brief', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-WorldMonitor-Key': key, Origin: 'https://worldmonitor.app' },
  body: JSON.stringify({ country_code: CC, framework: '' }),
  signal: AbortSignal.timeout(60_000),
}).catch((err) => ({ ok: false, status: 0, text: async () => String(err.cause?.code || err.message) }));
const secs = ((Date.now() - started) / 1000).toFixed(1);
const text = await res.text();
let b = {};
try { b = JSON.parse(text); } catch { /* not JSON */ }
console.log(`HTTP ${res.status} in ${secs}s: brief ${String(b.brief || '').length} chars, model "${b.model || ''}", ${b.sources?.length ?? 0} sources, ${b.evidence?.length ?? 0} evidence`);
if (!res.ok) console.log(`  body: ${text.slice(0, 300)}`);
else if (!b.brief) console.log(Number(secs) < 3 ? '  empty and fast: stopped before the AI' : '  empty and slow: the AI ran; its draft was likely rejected');
else console.log(`  ${String(b.brief).slice(0, 200).replace(/\s+/g, ' ')}...`);
