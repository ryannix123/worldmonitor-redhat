#!/usr/bin/env node
// Build-time patch for the "Ask" overlay (run in the builder stage after
// `vite build`, from the upstream checkout root):
//
//   1. dist/wm-ask.js            the overlay script
//      dist/wm-selfhost.js       hides the hosted service's sign-in / upgrade prompts
//   2. dist/dashboard.html       <script nonce="wm-static-bootstrap" src="/wm-ask.js" defer>
//                                before </head>. The dashboard CSP is
//                                'strict-dynamic' + that static nonce, so the
//                                nonce is what lets the script load.
//   3. docker/nginx.conf         two includes the entrypoint renders at start:
//                                  /tmp/nginx-ask-http.conf   (http{}: rate-limit zone)
//                                  /tmp/nginx-ask-server.conf (server{}: /ask/ routes)
//                                The runtime stage copies this patched file.
//
// Guarded like the other patches: any anchor missing, or already present,
// fails the build so a drift upstream is seen rather than silently skipped.
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const die = (m) => { console.error(`[wm-ask] ${m}`); process.exit(1); };
const NONCE = 'wm-static-bootstrap';

// --- nginx.conf --------------------------------------------------------------
const NGINX = 'docker/nginx.conf';
let ng = readFileSync(NGINX, 'utf8');
if (ng.includes('nginx-ask-')) die(`${NGINX} already has the ask includes`);
if (!ng.includes(`'nonce-${NONCE}'`)) die(`dashboard CSP in ${NGINX} no longer carries 'nonce-${NONCE}'; re-check how wm-ask.js is allowed to load`);
const httpAnchor = /^(\s*)include\s+\/tmp\/nginx-realip\.conf;\s*$/m;
if (!httpAnchor.test(ng)) die(`${NGINX}: http-level anchor (include /tmp/nginx-realip.conf;) not found`);
ng = ng.replace(httpAnchor, (m, ind) => `${m}\n${ind}include       /tmp/nginx-ask-http.conf;`);
const serverAnchor = /^(\s*)# API proxy → Node\.js local-api-server\s*$/m;
if (!serverAnchor.test(ng)) die(`${NGINX}: server-level anchor ("# API proxy → Node.js local-api-server") not found`);
ng = ng.replace(serverAnchor, (m, ind) => `${ind}# "Ask" overlay → OpenClaw (rendered by the entrypoint; 404 when not configured)\n${ind}include /tmp/nginx-ask-server.conf;\n\n${m}`);
writeFileSync(NGINX, ng);

// --- dist ------------------------------------------------------------------------
const HTML = 'dist/dashboard.html';
if (!existsSync(HTML)) die(`${HTML} not found — did the SPA entry get renamed again?`);
let html = readFileSync(HTML, 'utf8');
if (html.includes('/wm-ask.js') || html.includes('/wm-selfhost.js')) die(`${HTML} already loads the overlay scripts`);
if (!html.includes('</head>')) die(`${HTML} has no </head>`);
html = html.replace('</head>',
  `  <script nonce="${NONCE}" src="/wm-selfhost.js" defer></script>\n` +
  `  <script nonce="${NONCE}" src="/wm-ask.js" defer></script>\n  </head>`);
writeFileSync(HTML, html);
copyFileSync(join(here, 'wm-ask.js'), 'dist/wm-ask.js');
copyFileSync(join(here, 'wm-selfhost.js'), 'dist/wm-selfhost.js');

console.log('[wm-ask] injected: dist/wm-ask.js + dist/wm-selfhost.js, dashboard.html script tags, nginx ask includes');
