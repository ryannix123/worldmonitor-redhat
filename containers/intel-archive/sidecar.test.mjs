// The dashboard's API server (src-tauri/sidecar/local-api-server.mjs) replaces
// globalThis.fetch with an SSRF guard that refuses private and unresolvable
// hosts. After `patch-intel-history-env.mjs sidecar`, starting it in Docker
// mode must trust the configured INTEL_HISTORY_URL origin, and only that one.
// Run from the checkout root (the dashboard image build does):
//   node --test containers/intel-archive/sidecar.test.mjs

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

describe('API server SSRF guard trusts INTEL_HISTORY_URL in Docker mode', () => {
  let archive, other, archiveUrl, otherUrl, app;

  before(async () => {
    const listen = (srv) => new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    archive = createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); });
    other = createServer((req, res) => { res.writeHead(200); res.end('should never be reached'); });
    await listen(archive); await listen(other);
    archiveUrl = `http://127.0.0.1:${archive.address().port}`;
    otherUrl = `http://127.0.0.1:${other.address().port}`;
    process.env.LOCAL_API_MODE = 'docker';
    process.env.INTEL_HISTORY_URL = archiveUrl;
    await import(pathToFileURL(join(process.cwd(), 'src-tauri/sidecar/local-api-server.mjs')).href);
  });
  after(async () => { await app?.close?.(); archive.close(); other.close(); });

  it('blocks the private archive origin before the server registers its allowlist', async () => {
    await assert.rejects(fetch(`${archiveUrl}/healthz`), /SSRF blocked/);
  });

  it('allows exactly the configured origin once the server has started', async () => {
    const { createLocalApiServer } = await import(pathToFileURL(join(process.cwd(), 'src-tauri/sidecar/local-api-server.mjs')).href);
    app = await createLocalApiServer({ port: 0, logger: { log() {}, warn() {}, error() {}, info() {} } });
    await app.start();
    const res = await fetch(`${archiveUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    // Another private origin on the same host is still refused.
    await assert.rejects(fetch(`${otherUrl}/`), /SSRF blocked/);
  });
});
