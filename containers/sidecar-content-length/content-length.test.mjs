// The API server's fetch wrapper (src-tauri/sidecar/local-api-server.mjs)
// must send a Content-Length with a string body, or the gateway's POST-to-GET
// compatibility refuses the request with 405. Fails without
// containers/sidecar-content-length/patch.mjs. Run from the checkout root:
//   node --test containers/sidecar-content-length/content-length.test.mjs

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

describe('API server fetch wrapper sends Content-Length', () => {
  let echo, base, app;
  const seen = [];

  before(async () => {
    echo = createServer((req, res) => {
      seen.push({ cl: req.headers['content-length'], te: req.headers['transfer-encoding'] });
      req.resume();
      req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); });
    });
    await new Promise((resolve) => echo.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${echo.address().port}`;
    // Upstream trusts its configured relay origin in Docker mode, which lets
    // the guarded fetch reach this loopback echo server.
    process.env.LOCAL_API_MODE = 'docker';
    process.env.WS_RELAY_URL = base;
    const { createLocalApiServer } = await import(pathToFileURL(join(process.cwd(), 'src-tauri/sidecar/local-api-server.mjs')).href);
    app = await createLocalApiServer({ port: 0, logger: { log() {}, warn() {}, error() {}, info() {} } });
    await app.start();
  });
  after(async () => { await app?.close?.(); echo.close(); });

  it('a POST with a JSON string body carries Content-Length, not chunked encoding', async () => {
    const body = JSON.stringify({ country_code: 'IR', framework: '' });
    const res = await fetch(`${base}/api/intelligence/v1/get-country-intel-brief`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    });
    assert.equal(res.status, 200);
    const last = seen.at(-1);
    assert.equal(last.cl, String(Buffer.byteLength(body)), `no Content-Length (transfer-encoding: ${last.te})`);
    assert.equal(last.te, undefined);
  });

  it('a GET still sends no body headers', async () => {
    await fetch(`${base}/x`);
    assert.equal(seen.at(-1).cl, undefined);
  });
});
