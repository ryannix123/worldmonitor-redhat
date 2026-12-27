// node --test containers/relay-wait-redis/wait-redis.test.mjs
// Runs wait-redis.mjs as a preload in front of a stand-in main script against
// a stand-in redis-rest, the way the relay image's CMD does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const WAIT = join(dirname(fileURLToPath(import.meta.url)), 'wait-redis.mjs');
const dir = mkdtempSync(join(tmpdir(), 'wait-redis-'));
const MAIN = join(dir, 'main.cjs');
writeFileSync(MAIN, 'console.log("MAIN STARTED at " + Date.now());\n');

function run(env) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, ['--import', WAIT, MAIN], {
      env: { PATH: process.env.PATH, WAIT_REDIS_INTERVAL_MS: '100', ...env },
    });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => resolve({ code, out, ms: Date.now() - t0 }));
  });
}

// A redis-rest stand-in that refuses (503) until readyAt, then answers like
// redis-rest does, and checks the token.
async function fakeRedisRest(readyAfterMs) {
  const readyAt = Date.now() + readyAfterMs;
  const server = createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer tok') { res.writeHead(401); return res.end('{}'); }
    if (Date.now() < readyAt) { res.writeHead(503); return res.end('{}'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"result":null}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test('waits until redis-rest answers, then starts the relay', async () => {
  const { server, url } = await fakeRedisRest(700);
  const r = await run({ UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: 'tok' });
  server.close();
  assert.equal(r.code, 0);
  assert.match(r.out, /Waiting for Redis .*HTTP 503/);
  assert.match(r.out, /Redis ready after/);
  assert.ok(r.out.indexOf('Redis ready') < r.out.indexOf('MAIN STARTED'), 'main ran before Redis was ready');
  assert.ok(r.ms >= 600, `returned too early (${r.ms} ms)`);
});

test('starts at once, silently, when redis-rest is already up', async () => {
  const { server, url } = await fakeRedisRest(0);
  const r = await run({ UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: 'tok' });
  server.close();
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.out, /wait-redis/);
  assert.match(r.out, /MAIN STARTED/);
});

test('a wrong token is not "ready"', async () => {
  const { server, url } = await fakeRedisRest(0);
  const r = await run({ UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: 'wrong', WAIT_REDIS_MAX_SECONDS: '1' });
  server.close();
  assert.match(r.out, /HTTP 401/);
  assert.match(r.out, /starting the relay anyway/);
  assert.match(r.out, /MAIN STARTED/);
});

test('gives up after the limit and starts the relay anyway (nothing listening)', async () => {
  // A port that was just free: nothing listens there now.
  const probe = createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const r = await run({ UPSTASH_REDIS_REST_URL: `http://127.0.0.1:${port}`, WAIT_REDIS_MAX_SECONDS: '1' });
  assert.equal(r.code, 0);
  assert.match(r.out, /ECONNREFUSED/);
  assert.match(r.out, /starting the relay anyway/);
  assert.match(r.out, /MAIN STARTED/);
});

test('no Redis configured: no wait', async () => {
  const r = await run({});
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.out, /wait-redis/);
  assert.match(r.out, /MAIN STARTED/);
});
