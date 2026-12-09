/*
 * World Monitor, self-hosted learning edition: hide the hosted service's
 * sign-in and upgrade prompts.
 *
 * This install has no accounts and no Pro subscription, so those prompts can
 * only lead to worldmonitor.app's sign-up flow. Hiding them changes nothing
 * about what the dashboard can do — paid features stay locked, as they would
 * be anyway; they just stop advertising themselves. The source of every
 * component is unchanged (AGPL-3.0); this script is loaded after it.
 *
 * Two layers:
 *   1. CSS for the upsell components upstream names with stable classes.
 *   2. A small sweep for buttons and notices whose whole text is an upsell
 *      ("Sign In", "Upgrade to Pro", "Sign in to unlock premium features"),
 *      re-run as the page changes, because panels render lazily.
 * Plain script, no build step. Loaded from dashboard.html by inject.mjs.
 */
(function () {
  'use strict';
  if (window.__wmSelfHost) return;
  window.__wmSelfHost = true;

  var css = [
    // Soft walls (country-brief "Follow <country> — get weekly shifts by email",
    // "3rd brief" banners) carry a data-soft-wall attribute.
    '[data-soft-wall]',
    // "Sign in to save your panel view" toast.
    '.wm-workspace-save-pill',
    // Pro launch banner, Pro preview cards, sign-up lifecycle overlay.
    '.pro-banner', '.pro-preview', '.pro-preview__reopen', '.wm-lifecycle-overlay',
    // Header sign-in button.
    '.auth-signin-btn',
    // Country brief: "Sign in to unlock premium features" notice and the
    // padlocked "Upgrade to PRO for …" rows.
    '.cdp-brief-access', '.cdp-pro-locked',
    // Whole panels that are Pro-only: nothing to show without an account.
    '.panel.panel-is-locked', '.panel-locked-cta'
  ].join(',') + '{display:none!important}';
  var style = document.createElement('style');
  style.setAttribute('data-wm-selfhost', '');
  style.textContent = css;
  (document.head || document.documentElement).appendChild(style);

  // Whole-text matches only, so ordinary content that mentions these words
  // is never touched.
  var UPSELL = /^(sign in|sign in to (unlock|save|follow|keep|get|see)\b.*|upgrade to pro\b.*|unlock with pro|go pro|start (a |your )?free trial.*|free: save your layout.*)$/i;
  var CANDIDATES = 'button, a, [role="button"], p, span, div';

  function textOf(el) {
    return (el.textContent || '').replace(/\s+/g, ' ').trim();
  }
  function hide(el) {
    el.style.setProperty('display', 'none', 'important');
    el.setAttribute('data-wm-selfhost-hidden', '');
  }
  function sweep(root) {
    var nodes = (root.querySelectorAll ? root : document).querySelectorAll(CANDIDATES);
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.hasAttribute('data-wm-selfhost-hidden') || el.closest('.wma-panel')) continue;
      // Leaf-ish elements only: an element with many children is a container
      // whose text merely includes the phrase.
      if (el.children.length > 2) continue;
      var t = textOf(el);
      if (t.length > 80 || !UPSELL.test(t)) continue;
      hide(el);
      // A wrapper whose every child is now hidden goes too (e.g. a notice
      // made of "Sign in to unlock…" text plus its "Sign In" button).
      var p = el.parentElement;
      if (p && p !== document.body && p.children.length <= 3) {
        var all = true;
        for (var j = 0; j < p.children.length; j++) {
          if (!p.children[j].hasAttribute('data-wm-selfhost-hidden')) { all = false; break; }
        }
        if (all) hide(p);
      }
    }
  }

  var pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    setTimeout(function () { pending = false; sweep(document); }, 300);
  }
  function start() {
    sweep(document);
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
