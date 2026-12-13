// Self-hosted store for World Monitor's historical intelligence memory.
//
// Upstream keeps this archive in its hosted Convex backend
// (convex/intelHistory.ts), which a self-hosted deployment does not have.
// This is a small stand-in with the same semantics, on Node's built-in SQLite:
//
//   append    dedupe on dedupeKey across the whole store, first write wins
//             (no retractions here, so `retracted` is always 0)
//   search    cosine similarity against the stored 512-d vectors, with exact
//             domain / country / from / to filters and an optional minScore
//   timeline  newest occurredAt first, scoped by domain and/or country,
//             paged with an opaque cursor
//   prune     rows ingested more than RETENTION_DAYS ago are deleted
//
// Search is exact (brute force over an in-memory copy of the normalized
// vectors) rather than approximate: a 180-day archive of "noteworthy" records
// is tens of thousands of rows, a few milliseconds to scan.

import { DatabaseSync } from 'node:sqlite';

export const EMBED_DIMS = 512;
export const EMBED_MODEL = 'openai/text-embedding-3-small@512';
export const RETENTION_DAYS = 180;

export const MAX_APPEND_RECORDS = 100;
export const MAX_IDENTIFIER_LEN = 128;
export const MAX_DEDUPE_KEY_LEN = 256;
export const MAX_TITLE_LEN = 500;
export const MAX_SUMMARY_LEN = 2000;
export const MAX_SOURCE_URL_LEN = 2048;
export const MAX_COUNTRY_LEN = 8;
export const MAX_CATEGORY_LEN = 64;

const TIMELINE_DEFAULT_LIMIT = 50;
const TIMELINE_MAX_LIMIT = 200;
const SEARCH_DEFAULT_LIMIT = 20;
const SEARCH_MAX_LIMIT = 64;

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

// ---- validation (mirrors convex/http.ts) ----------------------------------

function optionalString(value, max) {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (typeof value !== 'string' || value.length === 0 || value.length > max) return { ok: false };
  return { ok: true, value };
}

function optionalNumber(value) {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false };
  return { ok: true, value };
}

export function isValidEmbedding(value) {
  return Array.isArray(value) && value.length === EMBED_DIMS
    && value.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function isHttpUrl(value) {
  try {
    const scheme = new URL(value).protocol;
    return scheme === 'https:' || scheme === 'http:';
  } catch {
    return false;
  }
}

export function validateRecord(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'record must be a JSON object' };
  }
  if (typeof raw.dedupeKey !== 'string' || raw.dedupeKey.length === 0 || raw.dedupeKey.length > MAX_DEDUPE_KEY_LEN) {
    return { ok: false, reason: `dedupeKey must be a non-empty string of at most ${MAX_DEDUPE_KEY_LEN} chars` };
  }
  if (typeof raw.title !== 'string' || raw.title.length === 0 || raw.title.length > MAX_TITLE_LEN) {
    return { ok: false, reason: `title must be a non-empty string of at most ${MAX_TITLE_LEN} chars` };
  }
  if (typeof raw.occurredAt !== 'number' || !Number.isFinite(raw.occurredAt)) {
    return { ok: false, reason: 'occurredAt must be a finite epoch-ms number' };
  }
  if (!isValidEmbedding(raw.embedding)) {
    return { ok: false, reason: `embedding must be an array of ${EMBED_DIMS} finite numbers` };
  }
  const country = optionalString(raw.country, MAX_COUNTRY_LEN);
  if (!country.ok) return { ok: false, reason: 'country must be a short ISO2-ish string' };
  const category = optionalString(raw.category, MAX_CATEGORY_LEN);
  if (!category.ok) return { ok: false, reason: `category must be a string of at most ${MAX_CATEGORY_LEN} chars` };
  const summary = optionalString(raw.summary, MAX_SUMMARY_LEN);
  if (!summary.ok) return { ok: false, reason: `summary must be a string of at most ${MAX_SUMMARY_LEN} chars` };
  const sourceUrl = optionalString(raw.sourceUrl, MAX_SOURCE_URL_LEN);
  if (!sourceUrl.ok) return { ok: false, reason: `sourceUrl must be a string of at most ${MAX_SOURCE_URL_LEN} chars` };
  if (sourceUrl.value !== undefined && !isHttpUrl(sourceUrl.value)) {
    return { ok: false, reason: 'sourceUrl must be an http(s) URL' };
  }
  return {
    ok: true,
    record: {
      dedupeKey: raw.dedupeKey,
      title: raw.title,
      occurredAt: raw.occurredAt,
      embedding: raw.embedding,
      country: country.value,
      category: category.value,
      summary: summary.value,
      sourceUrl: sourceUrl.value,
    },
  };
}

export function readQueryScope(body) {
  const domain = optionalString(body.domain, MAX_IDENTIFIER_LEN);
  if (!domain.ok) return { ok: false, error: 'INVALID_DOMAIN' };
  const country = optionalString(body.country, MAX_COUNTRY_LEN);
  if (!country.ok) return { ok: false, error: 'INVALID_COUNTRY' };
  const from = optionalNumber(body.from);
  if (!from.ok) return { ok: false, error: 'INVALID_FROM' };
  const to = optionalNumber(body.to);
  if (!to.ok) return { ok: false, error: 'INVALID_TO' };
  const limit = optionalNumber(body.limit);
  if (!limit.ok) return { ok: false, error: 'INVALID_LIMIT' };
  return { ok: true, scope: { domain: domain.value, country: country.value, from: from.value, to: to.value, limit: limit.value } };
}

// ---- vectors ----------------------------------------------------------------

function toUnitFloat32(values) {
  const v = Float32Array.from(values);
  let norm = 0;
  for (let i = 0; i < v.length; i++) norm += v[i] * v[i];
  norm = Math.sqrt(norm);
  if (norm > 0) for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

// ---- cursor -------------------------------------------------------------------

function encodeCursor(occurredAt, id) {
  return Buffer.from(JSON.stringify([occurredAt, id])).toString('base64url');
}

function decodeCursor(cursor) {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(parsed) && parsed.length === 2 && Number.isFinite(parsed[0]) && Number.isSafeInteger(parsed[1])) {
      return { occurredAt: parsed[0], id: parsed[1] };
    }
  } catch { /* fall through */ }
  return null;
}

// ---- store --------------------------------------------------------------------

function project(row) {
  const rec = {
    id: String(row.id),
    domain: row.domain,
    resource: row.resource,
    title: row.title,
    occurredAt: row.occurred_at,
    ingestedAt: row.ingested_at,
    runId: row.run_id,
    dedupeKey: row.dedupe_key,
  };
  if (row.country != null) rec.country = row.country;
  if (row.category != null) rec.category = row.category;
  if (row.summary != null) rec.summary = row.summary;
  if (row.source_url != null) rec.sourceUrl = row.source_url;
  return rec;
}

export function openStore(path, { now = () => Date.now() } = {}) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS intel_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      domain TEXT NOT NULL,
      resource TEXT NOT NULL,
      run_id TEXT NOT NULL,
      country TEXT,
      category TEXT,
      title TEXT NOT NULL,
      summary TEXT,
      source_url TEXT,
      occurred_at REAL NOT NULL,
      ingested_at INTEGER NOT NULL,
      dedupe_key TEXT NOT NULL UNIQUE,
      embedding BLOB NOT NULL,
      embedding_model TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS by_domain_occurred ON intel_history (domain, occurred_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS by_country_occurred ON intel_history (country, occurred_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS by_ingested ON intel_history (ingested_at);
  `);

  const insert = db.prepare(`
    INSERT OR IGNORE INTO intel_history
      (domain, resource, run_id, country, category, title, summary, source_url,
       occurred_at, ingested_at, dedupe_key, embedding, embedding_model)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const byId = db.prepare('SELECT * FROM intel_history WHERE id = ?');

  // In-memory copy of every vector, unit-normalized, for exact cosine search.
  const index = new Map();
  for (const row of db.prepare('SELECT id, domain, country, occurred_at, embedding FROM intel_history').iterate()) {
    // Copy first: a Float32Array view needs 4-byte alignment the BLOB may not have.
    const raw = new Float32Array(Uint8Array.from(row.embedding).buffer);
    index.set(Number(row.id), { vec: toUnitFloat32(raw), domain: row.domain, country: row.country, occurredAt: row.occurred_at });
  }

  function append({ domain, resource, runId, records }) {
    const ingestedAt = now();
    let inserted = 0;
    let skipped = 0;
    const seen = new Set();
    db.exec('BEGIN');
    try {
      for (const rec of records) {
        if (seen.has(rec.dedupeKey)) { skipped += 1; continue; }
        seen.add(rec.dedupeKey);
        const blob = new Uint8Array(Float32Array.from(rec.embedding).buffer);
        const result = insert.run(domain, resource, runId, rec.country ?? null, rec.category ?? null,
          rec.title, rec.summary ?? null, rec.sourceUrl ?? null, rec.occurredAt, ingestedAt,
          rec.dedupeKey, blob, EMBED_MODEL);
        if (result.changes > 0) {
          inserted += 1;
          index.set(Number(result.lastInsertRowid), {
            vec: toUnitFloat32(rec.embedding), domain, country: rec.country ?? null, occurredAt: rec.occurredAt,
          });
        } else {
          skipped += 1;
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { inserted, skipped, retracted: 0 };
  }

  function search({ embedding, domain, country, from, to, limit, minScore }) {
    const n = clamp(limit ?? SEARCH_DEFAULT_LIMIT, 1, SEARCH_MAX_LIMIT);
    const q = toUnitFloat32(embedding);
    const hits = [];
    for (const [id, e] of index) {
      if (domain !== undefined && e.domain !== domain) continue;
      if (country !== undefined && e.country !== country) continue;
      if (from !== undefined && e.occurredAt < from) continue;
      if (to !== undefined && e.occurredAt > to) continue;
      const score = dot(q, e.vec);
      if (minScore !== undefined && score < minScore) continue;
      hits.push([id, score]);
    }
    hits.sort((a, b) => b[1] - a[1] || b[0] - a[0]);
    const records = [];
    for (const [id, score] of hits.slice(0, n)) {
      const row = byId.get(id);
      if (row) records.push({ ...project(row), _score: score });
    }
    return { records, partial: false };
  }

  function timeline({ domain, country, from, to, limit, cursor }) {
    const n = clamp(limit ?? TIMELINE_DEFAULT_LIMIT, 1, TIMELINE_MAX_LIMIT);
    const where = [];
    const params = [];
    if (domain !== undefined) { where.push('domain = ?'); params.push(domain); }
    if (country !== undefined) { where.push('country = ?'); params.push(country); }
    if (from !== undefined) { where.push('occurred_at >= ?'); params.push(from); }
    if (to !== undefined) { where.push('occurred_at <= ?'); params.push(to); }
    if (cursor) {
      const c = decodeCursor(cursor);
      if (!c) return { error: 'INVALID_CURSOR' };
      where.push('(occurred_at < ? OR (occurred_at = ? AND id < ?))');
      params.push(c.occurredAt, c.occurredAt, c.id);
    }
    const sql = `SELECT * FROM intel_history ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY occurred_at DESC, id DESC LIMIT ?`;
    const rows = db.prepare(sql).all(...params, n + 1);
    const more = rows.length > n;
    const page = rows.slice(0, n);
    const last = page[page.length - 1];
    return {
      records: page.map(project),
      partial: more,
      nextCursor: more && last ? encodeCursor(last.occurred_at, Number(last.id)) : '',
    };
  }

  function prune({ retentionDays = RETENTION_DAYS } = {}) {
    const cutoff = now() - retentionDays * 86_400_000;
    const stale = db.prepare('SELECT id FROM intel_history WHERE ingested_at < ?').all(cutoff);
    if (stale.length === 0) return { deleted: 0 };
    db.prepare('DELETE FROM intel_history WHERE ingested_at < ?').run(cutoff);
    for (const row of stale) index.delete(Number(row.id));
    return { deleted: stale.length };
  }

  function stats() {
    const scopes = db.prepare(`SELECT domain, resource, COUNT(*) AS rows,
        MIN(occurred_at) AS oldest, MAX(occurred_at) AS newest, MAX(ingested_at) AS lastIngest
      FROM intel_history GROUP BY domain, resource ORDER BY domain, resource`).all()
      .map((r) => ({ ...r }));
    return { records: index.size, scopes };
  }

  return { append, search, timeline, prune, stats, close: () => db.close() };
}
