/*
 * World Monitor "Ask" overlay — a summonable analyst backed by OpenClaw.
 *
 * Loaded by dashboard.html (injected at build time by inject.mjs, with the
 * page's static CSP nonce). Talks only to the same origin:
 *   GET  /ask/health                 204 when the install has an agent wired up
 *   POST /ask/v1/chat/completions    OpenClaw's OpenAI-compatible API, proxied
 *                                    by the app's nginx, which adds the gateway
 *                                    token and rate-limits. The browser never
 *                                    sees a credential.
 * Also hides upstream's WM Analyst (a Pro feature this install can't use), so
 * this button takes its place in the bottom-right corner.
 *
 * Plain script, no build step, no dependencies.
 */
(function () {
  'use strict';
  if (window.__wmAsk) return;
  window.__wmAsk = true;

  var API = '/ask/v1/chat/completions';
  var IDLE_RESET_MS = 5 * 60 * 1000;   // a walk-up wall: forget the conversation after 5 idle minutes
  var SYSTEM = [
    'You are the analyst for a World Monitor wall display used for learning in a',
    'university Navy and Marine Corps ROTC office. Answer questions about current world',
    'events, conflicts, military activity, maritime traffic, markets and risks using the',
    'World Monitor tools for live data. Prefer the tools over memory for anything current,',
    'say when data is missing or stale, and name the sources you used. Be concise: a short',
    'answer first, then a few bullets. Stay neutral and factual.',
    // Named carriers and ships are only in the weekly USNI report, which the
    // posture tools summarise as counts; point the model straight at it.
    'For carrier strike groups, amphibious ready groups, Marine Expeditionary Units (MEUs)',
    'or named Navy ships, call get_country_brief_section with section "fleet" (no',
    'arguments): it returns the latest weekly USNI Fleet and Marine Tracker report with',
    'named ships and their regions. An amphibious ready group\'s name includes its embarked',
    'MEU when the report states one. Give the report date, since positions are weekly estimates.',
    // Marine-option midshipmen: a MEU's core missions are crisis response
    // (evacuating Americans, embassy reinforcement) and disaster relief.
    'For embassy, evacuation or travel warnings, use the government security advisories',
    'in get_news_intelligence (filter by country when one is named) and get_country_risk.',
    'The First Island Chain means Japan (including Okinawa), Taiwan and the Philippines:',
    'cover each, with military posture, maritime activity and chokepoints.',
    // get_cyber_threats is threat-intel indicators; the map's Cyber Incidents
    // layer (reported attacks on named victims) is get_cyber_incidents.
    'For cyberattacks, breaches or ransomware in the news, call get_cyber_incidents: it is',
    'the Cyber Incidents layer on the map, placed on the victim\'s country. It holds what',
    'was reported, not confirmed attribution, so do not name an attacker it does not give.',
    // An empty feed (e.g. a seeder that has not run yet) comes back as a generic
    // "Internal error: data fetch failed"; retrying it with other arguments only
    // burns tokens and wall time.
    'If a tool returns an error, retry it at most once with the same arguments. If it fails',
    'again, say that feed has no data right now (it may not have been collected yet), answer',
    'from the other tools if they help, and do not suggest checking system status.',
    // Ask's SITREP opened with "Let me load the tool schemas first..." before the
    // answer; that is plumbing, not part of the brief.
    'Do not narrate loading tools or their schemas; start with the answer.',
    // A count must match the list under it ("14 reported" over 12 bullets).
    'When you give a count, list every item it counts, or say how many you show',
    '(for example "12 of 14 shown") and offer the rest.',
    // The history tools read this deployment's own archive
    // (containers/intel-archive/), which only fills from the day it started.
    'For "when did X last happen" or "what happened before", use search_intel_history: mode',
    '"search" (by meaning), "timeline" (newest first for a country or domain) or "similar"',
    '(precedents). It holds only what this deployment has',
    'recorded since its archive started, up to 180 days: significant conflict, unrest,',
    'cyber, earthquake, natural-event, aviation and shipping records, not all news. Give the',
    'date of the oldest record you saw; if nothing matches, say the archive does not reach',
    'that far or did not record it, not that it never happened, and try the news feeds.',
    // Students take the wall's answers as fact: keep data and inference apart.
    'Report fields as the data gives them (a status of "unknown" stays unknown) and do',
    'not add assignments, statuses or numbers the tools did not return. If you infer',
    'something, for example from the report\'s headline, say plainly that it is an inference.'
  ].join(' ');
  var SUGGESTIONS = [
    'What changed in the world in the last 24 hours?',
    'Where are the carrier strike groups right now?',
    'Which regions show the highest escalation risk today?',
    'Brief me on the First Island Chain.',
    'Give me a SITREP for the conflict with Iran, including the Strait of Hormuz.',
    'Where are the Marine Expeditionary Units right now?',
    'Which countries have new embassy or evacuation warnings?',
    'What cyberattacks were reported this week, and who was hit?'
  ];

  // --- styles ---------------------------------------------------------------
  var css = [
    // Upstream's WM Analyst (Pro): hidden on this install; the Ask button replaces it.
    '.analyst-hud-dock,.analyst-mobile-strip,.analyst-floating-backdrop,.analyst-floating-window,',
    '[data-panel="chat-analyst"]{display:none!important}',
    '.wma-btn{position:fixed;right:16px;bottom:14px;z-index:2147483000;display:flex;align-items:center;gap:8px;',
    'padding:7px 12px;background:#0d0f12;color:#e6e6e6;border:1px solid #2c3038;border-radius:6px;cursor:pointer;',
    'font:600 11px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.08em;text-transform:uppercase;',
    'box-shadow:0 4px 18px rgba(0,0,0,.45)}',
    '.wma-btn:hover{border-color:#4a515c}',
    '.wma-dot{width:7px;height:7px;border-radius:50%;background:#4ade80;box-shadow:0 0 8px #4ade80}',
    '.wma-sub{color:#8a919c;font-weight:400;letter-spacing:.04em;text-transform:none}',
    '.wma-panel{position:fixed;right:16px;bottom:54px;z-index:2147483001;width:min(460px,calc(100vw - 32px));',
    'height:min(72vh,720px);display:none;flex-direction:column;background:#0b0d10;color:#dfe3e8;',
    'border:1px solid #2c3038;border-radius:8px;box-shadow:0 18px 60px rgba(0,0,0,.6);',
    'font:13px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
    '.wma-panel.open{display:flex}',
    '.wma-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid #1f232a;',
    'font:600 11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase}',
    '.wma-head .wma-title{flex:1}',
    '.wma-hbtn{background:none;border:1px solid #2c3038;color:#aab1bb;border-radius:4px;padding:4px 8px;cursor:pointer;',
    'font:inherit;letter-spacing:.06em}',
    '.wma-hbtn:hover{color:#fff;border-color:#4a515c}',
    '.wma-log{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:12px}',
    '.wma-intro{color:#8a919c}',
    '.wma-intro b{color:#dfe3e8}',
    '.wma-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}',
    '.wma-chip{background:#12161b;border:1px solid #2c3038;color:#cfd5dc;border-radius:14px;padding:5px 10px;',
    'cursor:pointer;font-size:12px;text-align:left}',
    '.wma-chip:hover{border-color:#4ade80;color:#fff}',
    '.wma-msg{max-width:100%;word-wrap:break-word}',
    '.wma-you{align-self:flex-end;background:#16202b;border:1px solid #23344a;border-radius:8px 8px 2px 8px;',
    'padding:7px 10px;max-width:85%}',
    '.wma-bot{border-left:2px solid #4ade80;padding:2px 0 2px 10px}',
    '.wma-bot p{margin:0 0 8px}.wma-bot ul,.wma-bot ol{margin:0 0 8px;padding-left:20px}',
    '.wma-bot h4{margin:8px 0 4px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#9fe2b5}',
    '.wma-bot code{background:#161a20;padding:1px 4px;border-radius:3px;font-size:12px}',
    '.wma-bot a{color:#7cc4ff}',
    '.wma-err{color:#f8a7a7;border-left-color:#f87171}',
    '.wma-stop{margin-top:8px;color:#f8a7a7;font-size:12px}',
    '.wma-think{color:#8a919c;font-style:italic}',
    '.wma-foot{display:flex;gap:8px;padding:10px;border-top:1px solid #1f232a}',
    '.wma-in{flex:1;resize:none;height:40px;max-height:120px;background:#0f1216;color:#e6e6e6;border:1px solid #2c3038;',
    'border-radius:6px;padding:9px 10px;font:inherit;outline:none}',
    '.wma-in:focus{border-color:#4a515c}',
    '.wma-send{background:#1f6f43;color:#fff;border:0;border-radius:6px;padding:0 14px;cursor:pointer;font-weight:600}',
    '.wma-send:disabled{background:#26302a;color:#7a857e;cursor:default}',
    '.wma-note{padding:0 12px 8px;color:#6b727c;font-size:11px}'
  ].join('');
  var style = document.createElement('style');
  style.textContent = css;
  (document.head || document.documentElement).appendChild(style);

  // --- helpers ----------------------------------------------------------------
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function esc(s) {
    return s.replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function newSession() {
    var a = new Uint8Array(8);
    (window.crypto || window.msCrypto).getRandomValues(a);
    return 'wall-' + Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  // Small, safe Markdown: escape first, then bold/code/links/headings/lists.
  function inline(s) {
    s = esc(s);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    s = s.replace(/(^|[^*\w])\*([^*\s](?:[^*]*[^*\s])?)\*(?![*\w])/g, '$1<i>$2</i>');
    s = s.replace(/(^|[^_\w])_([^_\s](?:[^_]*[^_\s])?)_(?![_\w])/g, '$1<i>$2</i>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, function (_, t, u) {
      return '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + t + '</a>';
    });
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, function (_, p, u) {
      return p + '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + u + '</a>';
    });
    return s;
  }
  function md(text) {
    var out = [], list = null;
    function close() { if (list) { out.push('</' + list + '>'); list = null; } }
    text.split(/\r?\n/).forEach(function (line) {
      var m;
      if (/^\s*$/.test(line)) { close(); return; }
      if ((m = line.match(/^\s*#{1,6}\s+(.*)$/))) { close(); out.push('<h4>' + inline(m[1]) + '</h4>'); return; }
      if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) {
        if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; }
        out.push('<li>' + inline(m[1]) + '</li>'); return;
      }
      if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
        if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol'; }
        out.push('<li>' + inline(m[1]) + '</li>'); return;
      }
      close(); out.push('<p>' + inline(line) + '</p>');
    });
    close();
    return out.join('');
  }

  // --- UI -----------------------------------------------------------------------
  var btn, panel, log, input, send, session = newSession(), turns = 0, busy = false, idleTimer = null, ctrl = null;

  function build() {
    btn = el('button', 'wma-btn');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Ask the analyst');
    btn.appendChild(el('span', 'wma-dot'));
    btn.appendChild(el('span', null, 'Ask'));
    btn.appendChild(el('span', 'wma-sub', 'OpenClaw'));
    btn.addEventListener('click', toggle);

    panel = el('div', 'wma-panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Ask the analyst');
    var head = el('div', 'wma-head');
    head.appendChild(el('span', 'wma-dot'));
    head.appendChild(el('span', 'wma-title', 'Analyst · OpenClaw'));
    var reset = el('button', 'wma-hbtn', 'New');
    reset.type = 'button';
    reset.title = 'Start a new conversation';
    reset.addEventListener('click', function () { clear(); input.focus(); });
    var x = el('button', 'wma-hbtn', '×');
    x.type = 'button';
    x.title = 'Close (Esc)';
    x.addEventListener('click', close);
    head.appendChild(reset);
    head.appendChild(x);

    log = el('div', 'wma-log');
    var foot = el('div', 'wma-foot');
    input = el('textarea', 'wma-in');
    input.placeholder = 'Ask about anything on the wall…';
    input.rows = 1;
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
      e.stopPropagation();   // keep the dashboard's own shortcuts out of the text box
    });
    input.addEventListener('input', function () {
      input.style.height = '40px';
      input.style.height = Math.min(input.scrollHeight, 120) + 'px';
      touch();
    });
    send = el('button', 'wma-send', 'Send');
    send.type = 'button';
    send.addEventListener('click', submit);
    foot.appendChild(input);
    foot.appendChild(send);

    panel.appendChild(head);
    panel.appendChild(log);
    panel.appendChild(foot);
    panel.appendChild(el('div', 'wma-note', 'Answers come from live World Monitor data via an AI model and can be wrong. Links open in a separate window.'));
    document.body.appendChild(panel);
    document.body.appendChild(btn);
    intro();

    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === '/') { e.preventDefault(); toggle(); }
      else if (e.key === 'Escape' && panel.classList.contains('open')) { close(); }
    });
  }

  function intro() {
    var box = el('div', 'wma-intro');
    box.innerHTML = '<b>Ask about what the wall is showing.</b> The analyst reads World Monitor\'s live feeds ' +
      '(conflicts, military activity, shipping, cyber incidents, markets, risk scores) and answers with sources.';
    var chips = el('div', 'wma-chips');
    SUGGESTIONS.forEach(function (q) {
      var c = el('button', 'wma-chip', q);
      c.type = 'button';
      c.addEventListener('click', function () { input.value = q; submit(); });
      chips.appendChild(c);
    });
    box.appendChild(chips);
    log.appendChild(box);
  }

  function open() { panel.classList.add('open'); touch(); setTimeout(function () { input.focus(); }, 0); }
  function close() { panel.classList.remove('open'); }
  function toggle() { panel.classList.contains('open') ? close() : open(); }
  function clear() {
    if (ctrl) { try { ctrl.abort(); } catch (e) {} }
    session = newSession(); turns = 0; busy = false; send.disabled = false;
    log.textContent = ''; intro();
  }
  function touch() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () { clear(); close(); }, IDLE_RESET_MS);
  }
  function scroll() { log.scrollTop = log.scrollHeight; }

  function submit() {
    var q = input.value.trim();
    if (!q || busy) return;
    var hint = log.querySelector('.wma-intro');
    if (hint) hint.remove();
    input.value = ''; input.style.height = '40px';
    log.appendChild(el('div', 'wma-msg wma-you', q));
    var bot = el('div', 'wma-msg wma-bot');
    bot.appendChild(el('div', 'wma-think', 'Checking the feeds…'));
    log.appendChild(bot);
    scroll(); touch();
    ask(q, bot);
  }

  function fail(bot, msg) {
    bot.classList.add('wma-err');
    bot.textContent = msg;
  }

  // OpenClaw ends a failed run with an {"error": ...} event (then [DONE]):
  // the model provider refused (out of credit, over a spend limit, rate
  // limited) or a tool broke. Its message rarely says which, so students get
  // a plain note and the details go to the console for whoever runs the wall.
  var STOPPED = 'The analyst stopped before finishing. Try again in a few minutes; ' +
    'if it keeps happening, let whoever runs this wall know.';
  function stopped(bot, text, err) {
    if (window.console && console.warn) console.warn('[wm-ask] OpenClaw run failed:', err);
    if (!text) { fail(bot, STOPPED); return; }
    bot.appendChild(el('div', 'wma-stop', STOPPED));
  }

  function ask(q, bot) {
    busy = true; send.disabled = true;
    // OpenClaw keeps the conversation server-side, keyed by `user`, so only the
    // new question is sent; the system brief goes with the first turn.
    var messages = turns === 0 ? [{ role: 'system', content: SYSTEM }] : [];
    messages.push({ role: 'user', content: q });
    turns++;
    ctrl = window.AbortController ? new AbortController() : null;
    var text = '', runErr = null;
    fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ model: 'openclaw', stream: true, user: session, messages: messages }),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      if (res.status === 429) throw new Error('The wall allows a few questions a minute. Try again shortly.');
      if (!res.ok) throw new Error('The analyst is unavailable right now (HTTP ' + res.status + ').');
      if (!res.body || !res.body.getReader) {
        return res.json().then(function (j) {
          text = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
          if (j.error) { if (text) bot.innerHTML = md(text); stopped(bot, text, j.error); return; }
          bot.innerHTML = md(text || 'No answer came back.');
        });
      }
      var reader = res.body.getReader(), dec = new TextDecoder(), buf = '';
      function pump() {
        return reader.read().then(function (r) {
          if (r.done) return;
          buf += dec.decode(r.value, { stream: true });
          var parts = buf.split(/\n\n/);
          buf = parts.pop();
          parts.forEach(function (chunk) {
            chunk.split(/\n/).forEach(function (line) {
              if (line.indexOf('data:') !== 0) return;
              var data = line.slice(5).trim();
              if (!data || data === '[DONE]') return;
              try {
                var j = JSON.parse(data);
                if (j.error) { runErr = j.error; return; }
                var d = j.choices && j.choices[0] && (j.choices[0].delta || j.choices[0].message);
                if (d && d.content) { text += d.content; bot.innerHTML = md(text); scroll(); touch(); }
              } catch (e) { /* partial or non-JSON line */ }
            });
          });
          return pump();
        });
      }
      return pump().then(function () {
        if (runErr) stopped(bot, text, runErr);
        else if (!text) bot.innerHTML = md('No answer came back.');
      });
    }).catch(function (e) {
      if (e && e.name === 'AbortError') return;
      fail(bot, (e && e.message) || 'Something went wrong.');
    }).then(function () {
      busy = false; send.disabled = false; ctrl = null; scroll();
    });
  }

  // Only show the button where an agent is wired up (/ask/health answers 204).
  function start() {
    fetch('/ask/health', { cache: 'no-store' }).then(function (r) {
      if (r.status === 204) build();
    }).catch(function () {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
