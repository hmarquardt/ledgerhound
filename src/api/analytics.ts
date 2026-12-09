/**
 * The CFLab analytics client, served first-party from `/assets/analytics.js`.
 *
 * WHY FIRST-PARTY: the portfolio standard allows either the shared collector script or a
 * first-party client that posts to the same `POST /collect` contract. A first-party client lets the
 * Content-Security-Policy stay `script-src 'self'` with no third-party origin, and it lets the
 * privacy behaviour be read, tested and audited in this repository instead of trusted.
 *
 * The privacy invariants are the point, not a disclaimer:
 *   - cookieless; the only identifier is an anonymous sessionStorage id that rotates after 30
 *     minutes of inactivity and dies with the tab;
 *   - no localStorage, no fingerprinting, no cross-site identifier;
 *   - Do Not Track and Global Privacy Control both silence it entirely;
 *   - only the pathname leaves the browser, plus the five UTM parameters when present — never a
 *     query string, never a payment reference, never an invoice number;
 *   - every failure is swallowed: analytics must never affect rendering or navigation.
 *
 * The Worker only emits this script on indexable public pages served from the canonical origin
 * (see `src/api/layout.ts`), so preview hosts, the workspace, payment requests and 404 pages never
 * load it at all.
 */

import type { Settings } from "../worker/settings.ts";

export const ANALYTICS_ENDPOINT = "https://analytics.aismallbizguru.com/collect";

/** The collector contract, as one small script. Kept dependency-free and under 3 KiB. */
export function analyticsClientJs(): string {
  return `(function () {
  "use strict";
  try {
    // Configuration arrives as data attributes on this tag, never as an inline script: the
    // Content-Security-Policy is script-src 'self' and stays that way.
    var tag = document.currentScript || document.querySelector("script[data-lh-analytics]");
    var ds = tag && tag.dataset;
    // The fallback exists so the client can be exercised from a harness (and from a future
    // bundle) without a matching tag. It must only win when the tag carries no Site, otherwise an
    // injected copy of this script would silently disable itself.
    var CFG = ds && ds.site
      ? { site: ds.site, host: ds.host, endpoint: ds.endpoint }
      : window.__lhAnalytics;
    if (!CFG || !CFG.site || !CFG.endpoint) return;
    if (navigator.doNotTrack === "1" || window.doNotTrack === "1") return;
    if (navigator.globalPrivacyControl === true) return;
    if (location.hostname === "localhost" || location.hostname === "127.0.0.1") return;
    if (CFG.host && location.hostname !== CFG.host) return;

    var KEY = "lh_s";
    var TTL = 30 * 60 * 1000;
    function session() {
      var now = Date.now();
      var raw = null;
      try { raw = sessionStorage.getItem(KEY); } catch (e) { raw = null; }
      var state = null;
      try { state = raw ? JSON.parse(raw) : null; } catch (e) { state = null; }
      if (!state || typeof state.id !== "string" || !(now - state.at < TTL)) {
        state = { id: "s_" + Math.random().toString(36).slice(2) + now.toString(36), at: now };
      }
      state.at = now;
      try { sessionStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* storage disabled */ }
      return state.id;
    }

    function uid() {
      return "e_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    }

    var UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
    var params = new URLSearchParams(location.search);
    var utm = {};
    var hasUtm = false;
    for (var i = 0; i < UTM.length; i += 1) {
      var value = params.get(UTM[i]);
      if (value) {
        utm[UTM[i].slice(4)] = String(value).slice(0, 120);
        hasUtm = true;
      }
    }

    var payload = {
      site: CFG.site,
      kind: "pageview",
      name: "pageview",
      path: location.pathname.slice(0, 300),
      session: session(),
      event_uid: uid()
    };
    if (document.referrer) {
      try {
        var ref = new URL(document.referrer);
        if (ref.hostname !== location.hostname) payload.referrer = ref.origin + ref.pathname;
      } catch (e) { /* ignore an unparseable referrer */ }
    }
    if (hasUtm) payload.utm = utm;

    fetch(CFG.endpoint, {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    }).catch(function () { /* silent */ });
  } catch (e) { /* silent: analytics never breaks the page */ }
})();`;
}

/** Absolute URL of the client, or null when analytics is not configured for this deployment. */
export function analyticsAssetPath(settings: Settings): string | null {
  return settings.cflabSiteId ? "/assets/analytics.js" : null;
}
