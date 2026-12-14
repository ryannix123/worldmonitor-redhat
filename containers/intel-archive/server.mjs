#!/usr/bin/env node
// HTTP front for the self-hosted intel-history archive (see store.mjs).
//
// Serves the three routes upstream's code calls on its hosted backend, with
// the same request and response shapes:
//
//   POST /relay/intel-history          seeders append records
//                                      (Authorization: Bearer <secret>)
//   POST /api/internal-intel-search    dashboard: search / similar events
//   POST /api/internal-intel-timeline  dashboard: newest-first timeline
//                                      (x-convex-shared-secret: <secret>)
//
// Upstream's writer (scripts/_seed-history.mjs) and reader
// (server/_shared/intel-history-client.ts) are pointed here by
// INTEL_HISTORY_URL / INTEL_HISTORY_SECRET (containers/patch-intel-history-env.mjs),
// so nothing else in the app sees this service. One secret guards every route.
//
//   GET /healthz   liveness: {"ok":true,"records":N}
//   GET /stats     row counts per domain/resource (same secret, either header)
//
// Env: INTEL_HISTORY_SECRET (required), INTEL_HISTORY_DB (default
// /data/intel-history.db), PORT (default 8080), INTEL_HISTORY_RETENTION_DAYS
// (default 180).

import { createServer } from 'node:http';
import { timingSafeEqual, createHash } from 'node:crypto';
import {
  openStore, validateRecord, readQueryScope, isValidEmbedding,
  MAX_APPEND_RECORDS, MAX_IDENTIFIER_LEN, RETENTION_DAYS,
} from './store.mjs';

const MAX_BODY_BYTES = 4 * 1024 * 1024; // 100 records x (512 numbers + text) is ~1.2 MB
const PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;

function sameSecret(provided, expected) {
  // Hash both so the comparison is constant-time whatever the lengths.
  const a = createHash('sha256').update(String(provided)).digest();
  const b = createHash('sha256').update(String(expected)).digest();
  return expected.length > 0 && timingSafeEqual(a, b);
}

function bearer(req) {
  return String(req.headers.authorization ?? '').replace(/^Bearer\s+/, '');
}

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) });
  res.end(json);
}

async function readJsonObject(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return { tooLarge: true };
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? { value } : {};
  } catch {
    return {};
  }
}

export function createArchiveServer({ store, secret, log = console }) {
  if (!secret) throw new Error('INTEL_HISTORY_SECRET is required');

  async function handleAppend(req, res) {
    if (!sameSecret(bearer(req), secret)) return send(res, 401, { error: 'UNAUTHORIZED' });
    const { value: body, tooLarge } = await readJsonObject(req);
    if (tooLarge) return send(res, 413, { error: 'BODY_TOO_LARGE' });
    if (!body) return send(res, 400, { error: 'INVALID_JSON' });
    const missing = ['domain', 'resource', 'runId'].filter((f) =>
      typeof body[f] !== 'string' || body[f].length === 0 || body[f].length > MAX_IDENTIFIER_LEN);
    if (missing.length > 0) return send(res, 400, { error: 'MISSING_FIELDS', required: missing });
    if (!Array.isArray(body.records) || body.records.length === 0) {
      return send(res, 400, { error: 'MISSING_FIELDS', required: ['records'] });
    }
    if (body.records.length > MAX_APPEND_RECORDS) {
      return send(res, 400, { error: 'TOO_MANY_RECORDS', max: MAX_APPEND_RECORDS, got: body.records.length });
    }
    const records = [];
    for (let i = 0; i < body.records.length; i++) {
      const checked = validateRecord(body.records[i]);
      if (!checked.ok) return send(res, 400, { error: 'INVALID_RECORD', index: i, reason: checked.reason });
      records.push(checked.record);
    }
    const result = store.append({ domain: body.domain, resource: body.resource, runId: body.runId, records });
    log.log(`[intel-archive] append ${body.domain}/${body.resource}: inserted ${result.inserted}, deduped ${result.skipped}`);
    return send(res, 200, result);
  }

  async function handleRead(req, res, kind) {
    if (!sameSecret(req.headers['x-convex-shared-secret'] ?? '', secret)) {
      return send(res, 401, { error: 'UNAUTHORIZED' });
    }
    const { value: body, tooLarge } = await readJsonObject(req);
    if (tooLarge) return send(res, 413, { error: 'BODY_TOO_LARGE' });
    if (!body) return send(res, 400, { error: 'INVALID_JSON' });
    if (kind === 'search' && !isValidEmbedding(body.embedding)) {
      return send(res, 400, { error: 'INVALID_EMBEDDING', expectedDimensions: 512 });
    }
    const parsed = readQueryScope(body);
    if (!parsed.ok) return send(res, 400, { error: parsed.error });
    const scope = parsed.scope;

    if (kind === 'search') {
      const { minScore } = body;
      if (minScore !== undefined && (typeof minScore !== 'number' || !Number.isFinite(minScore) || minScore < -1 || minScore > 1)) {
        return send(res, 400, { error: 'INVALID_MIN_SCORE' });
      }
      return send(res, 200, store.search({ embedding: body.embedding, ...scope, ...(typeof minScore === 'number' ? { minScore } : {}) }));
    }

    if (scope.domain === undefined && scope.country === undefined) {
      return send(res, 400, { error: 'MISSING_SCOPE', required: ['domain', 'country'], mode: 'any_of' });
    }
    const { cursor } = body;
    if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 4096)) {
      return send(res, 400, { error: 'INVALID_CURSOR' });
    }
    const result = store.timeline({ ...scope, ...(cursor ? { cursor } : {}) });
    if (result.error) return send(res, 400, { error: result.error });
    return send(res, 200, result);
  }

  return createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://x').pathname;
      if (req.method === 'GET' && path === '/healthz') return send(res, 200, { ok: true, records: store.stats().records });
      if (req.method === 'GET' && path === '/stats') {
        const provided = req.headers['x-convex-shared-secret'] ?? bearer(req);
        if (!sameSecret(provided, secret)) return send(res, 401, { error: 'UNAUTHORIZED' });
        return send(res, 200, store.stats());
      }
      if (req.method === 'POST' && path === '/relay/intel-history') return await handleAppend(req, res);
      if (req.method === 'POST' && path === '/api/internal-intel-search') return await handleRead(req, res, 'search');
      if (req.method === 'POST' && path === '/api/internal-intel-timeline') return await handleRead(req, res, 'timeline');
      return send(res, 404, { error: 'NOT_FOUND' });
    } catch (err) {
      log.error(`[intel-archive] ${req.method} ${req.url} failed: ${err?.message || err}`);
      if (!res.headersSent) send(res, 500, { error: 'INTERNAL' });
    }
  });
}

// Run directly: node server.mjs
if (import.meta.url === `file://${process.argv[1]}`) {
  const secret = process.env.INTEL_HISTORY_SECRET ?? '';
  if (!secret) {
    console.error('[intel-archive] INTEL_HISTORY_SECRET is not set; refusing to start');
    process.exit(1);
  }
  const dbPath = process.env.INTEL_HISTORY_DB || '/data/intel-history.db';
  const retentionDays = Number(process.env.INTEL_HISTORY_RETENTION_DAYS) || RETENTION_DAYS;
  let store;
  try {
    store = openStore(dbPath);
  } catch (err) {
    console.error(`[intel-archive] cannot open ${dbPath}: ${err?.message || err}`);
    console.error(`[intel-archive] the directory must be writable by uid ${process.getuid?.()} (gid ${process.getgid?.()}); check the volume's ownership`);
    process.exit(1);
  }
  const pruneNow = () => {
    try {
      const { deleted } = store.prune({ retentionDays });
      if (deleted) console.log(`[intel-archive] pruned ${deleted} record(s) older than ${retentionDays} days`);
    } catch (err) {
      console.error(`[intel-archive] prune failed: ${err?.message || err}`);
    }
  };
  pruneNow();
  setInterval(pruneNow, PRUNE_EVERY_MS).unref();
  const port = Number(process.env.PORT) || 8080;
  const server = createArchiveServer({ store, secret });
  server.listen(port, () => console.log(`[intel-archive] listening on :${port}, ${store.stats().records} record(s) in ${dbPath}, retention ${retentionDays} days`));
  const stop = () => server.close(() => { store.close(); process.exit(0); });
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
