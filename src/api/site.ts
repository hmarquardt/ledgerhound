/**
 * Site-level concerns: canonical origin, security headers, crawler files, version endpoint and
 * the first-party CFLab analytics client.
 *
 * WHY THIS IS ONE MODULE: every one of these is a cross-cutting response property, and applying
 * them at the single point where responses are produced is the only way to keep the guarantee.
 * A page that forgets its CSP is a page that can be framed; a route that forgets `noindex` is a
 * route that leaks a merchant's books into an index.
 *
 * The Elastic Banana standard (WPS-01..WPS-28) is the source of these requirements; the mapping is
 * recorded in docs/PHASE_3_1_RELEASE_READINESS.md rather than in code comments, so the code can
 * stay about behaviour.
 */

import type { Settings } from "../worker/settings.ts";

/** Versioned so a changed card is re-fetched by every scraper instead of served stale. */
export const SOCIAL_CARD_PATH = "/og.png?v=2026-12-09";
export const SOCIAL_CARD_ALT =
  "LedgerHound: \u201cYou run your business. We'll follow the money.\u201d Autonomous accounts receivable for businesses that accept cryptocurrency.";
export const SITE_NAME = "LedgerHound";

/**
 * The canonical origin for metadata.
 *
 * `PUBLIC_BASE_URL` wins so a preview deployment keeps the production canonical (WPS-09: a preview
 * must not create a second indexable identity). When it is unset — local development — the request
 * origin is used so the metadata stays self-consistent and testable.
 */
export function canonicalOrigin(settings: Settings, requestUrl: string): string {
  if (settings.publicBaseUrl) return settings.publicBaseUrl.replace(/\/$/, "");
  try {
    return new URL(requestUrl).origin;
  } catch {
    return "http://localhost";
  }
}

/** True when this request is being served from somewhere other than the canonical origin. */
export function isPreviewHost(settings: Settings, requestUrl: string): boolean {
  if (!settings.publicBaseUrl) return false;
  try {
    const canonical = new URL(settings.publicBaseUrl).host;
    return new URL(requestUrl).host !== canonical;
  } catch {
    return true;
  }
}

/**
 * Pages that may be indexed: the landing page and the demonstration. Everything else is a
 * merchant's private workspace, a payment request, a credential form or an error.
 */
export function isIndexablePath(pathname: string): boolean {
  return pathname === "/" || pathname === "/demo" || pathname.startsWith("/demo/");
}

const CSP = [
  "default-src 'none'",
  // No 'unsafe-inline' and no third-party origin: the only script is our own /assets/analytics.js.
  // static.cloudflareinsights.com is the Cloudflare RUM beacon, which the *edge* injects into HTML
  // for this zone. It is not in our output and cannot be disabled per-Worker — the zone setting is
  // not even readable with this session's scope (HTTP 9109). Blocking it produced a CSP violation in
  // the browser console on every page, which is a real defect, and the portfolio's own production app
  // (deadreckoning.elasticbanana.com) permits exactly these two origins. Nothing else is allowed: no
  // wildcard, no http origin, no other third party, and our own analytics stays first-party.
  "script-src 'self' https://static.cloudflareinsights.com",
  // Inline styles are required: the design system ships as one inlined <style> block and the
  // templates use style attributes. Style injection cannot execute script.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' https://analytics.aismallbizguru.com https://cloudflareinsights.com",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "require-trusted-types-for 'script'",
].join("; ");

const PERMISSIONS_POLICY = [
  "accelerometer=()",
  "camera=()",
  "geolocation=()",
  "gyroscope=()",
  "magnetometer=()",
  "microphone=()",
  "payment=()",
  "usb=()",
  "interest-cohort=()",
].join(", ");

export interface HeaderOptions {
  /** HTML documents get the full policy; assets get the transport-level ones. */
  readonly kind: "document" | "asset" | "data";
  /** Private surfaces (workspace, API, login, payment requests) must never be indexed or cached. */
  readonly noindex?: boolean;
  readonly cacheControl?: string;
}

/**
 * Security headers for every response the Worker produces.
 *
 * Applied centrally (see `respond`), because a per-route header is a header that will eventually
 * be forgotten. `frame-ancestors 'none'` and `X-Frame-Options: DENY` are deliberately redundant:
 * the CSP directive is the modern control, the header still protects older clients.
 */
export function securityHeaders(options: HeaderOptions): Record<string, string> {
  const headers: Record<string, string> = {
    "content-security-policy": CSP,
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin",
    "permissions-policy": PERMISSIONS_POLICY,
    "strict-transport-security": "max-age=31536000",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
  };
  if (options.kind === "document") {
    headers["cache-control"] = options.cacheControl ?? "no-store";
  } else if (options.cacheControl) {
    headers["cache-control"] = options.cacheControl;
  }
  if (options.noindex) headers["x-robots-tag"] = "noindex, nofollow";
  return headers;
}

/** `robots.txt`: public pages yes, everything stateful or private no, sitemap advertised. */
export function robotsTxt(origin: string): string {
  return [
    "# LedgerHound",
    "User-agent: *",
    "Allow: /$",
    "Allow: /demo",
    "Allow: /demo/",
    "Disallow: /app",
    "Disallow: /app/",
    "Disallow: /api/",
    "Disallow: /login",
    "Disallow: /logout",
    "Disallow: /pay/",
    "",
    `Sitemap: ${origin}/sitemap.xml`,
    "",
  ].join("\n");
}

/** `sitemap.xml`: only the two indexable route families. Never the workspace, never a case id. */
export function sitemapXml(origin: string, lastmod: string): string {
  const urls = [
    { loc: `${origin}/`, priority: "1.0" },
    { loc: `${origin}/demo`, priority: "0.8" },
  ];
  const entries = urls
    .map(
      (entry) =>
        `  <url><loc>${entry.loc}</loc><lastmod>${lastmod}</lastmod><changefreq>weekly</changefreq><priority>${entry.priority}</priority></url>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

/** The exact revision this Worker is running, for release verification (WPS-26). */
export function versionPayload(settings: Settings, now: string): Record<string, string | boolean | null> {
  return {
    app: "ledgerhound",
    version: "0.4.0-phase3.1",
    commit: settings.deployCommit ?? "unknown",
    network: settings.network,
    policyId: settings.policy.policyId,
    // The investigator model is a deployment decision and is shown publicly on the landing page,
    // so it belongs here; credentials remain presence-only.
    model: settings.openRouterModel,
    // Never the token, never a key: presence only.
    modelProviderConfigured: Boolean(settings.openRouterKey),
    coingeckoConfigured: Boolean(settings.coingeckoKey),
    ingestEnabled: settings.ingestEnabled,
    investigationsEnabled: settings.investigationsEnabled,
    paymentRequestsDisabled: settings.paymentRequestsDisabled,
    demoStatus: settings.demoStatus,
    analytics: settings.cflabSiteId ? "configured" : "disabled",
    servedAt: now,
  };
}
