/**
 * The page shell.
 *
 * Two modes, one stylesheet:
 *   - `public` — landing page, live demonstration, payment request pages. No admin affordances;
 *     a visitor who has not signed in cannot reach the workspace at all.
 *   - `app` — the merchant workspace. The nav is the workspace and "Sign out" is always visible.
 *
 * Everything is dependency-free: CSS is inlined from `theme.ts`, the favicon and logo are inline
 * SVG, and there is no third-party script, font or analytics request on any page.
 */

import { FAVICON_DATA_URI, brandMark } from "./brand.ts";
import { esc } from "./html.ts";
import { THEME_CSS } from "./theme.ts";
import { ANALYTICS_ENDPOINT } from "./analytics.ts";
import { SITE_NAME, SOCIAL_CARD_ALT, SOCIAL_CARD_PATH } from "./site.ts";

export const REPOSITORY_URL = "https://github.com/hmarquardt/ledgerhound";
export const ELASTIC_BANANA_URL = "https://elasticbanana.com";

export const DEFAULT_DESCRIPTION =
  "LedgerHound is an autonomous accounts-receivable investigator for businesses that accept cryptocurrency. It verifies payments, reconciles invoices and explains anything that needs your attention.";

export interface LayoutOptions {
  readonly title: string;
  readonly description?: string;
  readonly merchantName: string;
  readonly network: string;
  readonly active?: string;
  readonly mode?: "public" | "app";
  readonly admin: boolean;
  readonly body: string;
  /** A notice rendered directly under the header, e.g. the demonstration bar. */
  readonly banner?: string;
  /** True for pages that must not be indexed (admin, payment request pages). */
  readonly noindex?: boolean;
  /** Canonical origin used for every absolute URL. */
  readonly originUrl?: string;
  /** Canonical path for this page (no query, no fragment). */
  readonly pathname?: string;
  /** Indexable pages emit a canonical link, an `index` robots directive and analytics. */
  readonly indexable?: boolean;
  /** CFLab Site ID; when absent no collector is emitted at all. */
  readonly analyticsSiteId?: string | null;
  /** Emit the canonical link even when the page must not be indexed (preview hosts). */
  readonly emitCanonical?: boolean;
}

const APP_NAV: ReadonlyArray<readonly [string, string]> = [
  ["/app", "Overview"],
  ["/app/invoices", "Invoices"],
  ["/app/payments", "Payments"],
  ["/app/attention", "Attention"],
  ["/app/investigations", "Investigations"],
  ["/app/journal", "Journal"],
];

const PUBLIC_NAV: ReadonlyArray<readonly [string, string]> = [
  ["/#how", "How it works"],
  ["/demo", "Live demonstration"],
  ["/demo#investigations", "Investigations"],
];

const DEMO_NAV: ReadonlyArray<readonly [string, string]> = [
  ["/demo", "Overview"],
  ["/demo/invoices", "Invoices"],
  ["/demo/payments", "Payments"],
  ["/demo/exceptions", "Exceptions"],
  ["/demo/investigations", "Investigations"],
  ["/demo/journal", "Journal"],
];

function navHtmlFor(options: LayoutOptions): string {
  const mode = options.mode ?? "app";
  const nav =
    mode === "app"
      ? APP_NAV
      : options.active?.startsWith("/demo")
        ? DEMO_NAV
        : PUBLIC_NAV;
  return nav
    .map(([href, label]) =>
      options.active === href ? `<a href="${href}" aria-current="page">${label}</a>` : `<a href="${href}">${label}</a>`,
    )
    .join("");
}

function sessionLinkFor(options: LayoutOptions): string {
  if ((options.mode ?? "app") === "app") return `<a href="/logout">Sign out</a>`;
  return options.admin
    ? `<a class="btn small" href="/app">Open workspace</a>`
    : `<a class="btn small secondary" href="/login">Sign in</a>`;
}

export function layout(options: LayoutOptions): string {
  const origin = (options.originUrl ?? "https://ledgerhound.elasticbanana.com").replace(/\/$/, "");
  const pathname = options.pathname ?? options.active ?? "/";
  const description = options.description ?? DEFAULT_DESCRIPTION;
  const indexable = options.indexable === true;
  const canonical = `${origin}${pathname === "/" ? "/" : pathname}`;
  const socialImage = `${origin}${SOCIAL_CARD_PATH}`;
  const pageTitle = `${options.title} · ${SITE_NAME}`;
  // Analytics is emitted only where it belongs: an indexable page on the canonical origin, with a
  // registered Site. Preview hosts, the workspace, payment requests and 404 pages never load it.
  const analyticsTag =
    indexable && options.analyticsSiteId
      ? `<script defer src="/assets/analytics.js" data-lh-analytics data-site="${esc(options.analyticsSiteId)}" data-host="${esc(hostOf(origin))}" data-endpoint="${ANALYTICS_ENDPOINT}"></script>`
      : "";
  const nav = navHtmlFor(options);
  const sessionLink = sessionLinkFor(options);
  const footerLinks =
    options.mode === "app" || (options.mode ?? "app") === "app"
      ? `<a href="/demo">Public demonstration</a><a href="/api/health">Status</a><a href="${REPOSITORY_URL}">Source</a>`
      : `<a href="/login">Merchant sign-in</a><a href="${REPOSITORY_URL}">Source</a><a href="${REPOSITORY_URL}/blob/main/docs/PHASE_3_REPORT.md">Method</a>`;

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(pageTitle)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#16402F">
<meta name="color-scheme" content="light">
<meta name="robots" content="${indexable ? "index,follow,max-image-preview:large,max-snippet:-1" : "noindex,nofollow"}">
<link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URI}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/brand-mark.svg">
${(options.emitCanonical ?? indexable) ? `<link rel="canonical" href="${esc(canonical)}">` : ""}
<meta property="og:type" content="website">
<meta property="og:site_name" content="${SITE_NAME}">
<meta property="og:title" content="${esc(pageTitle)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${esc(socialImage)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:type" content="image/png">
<meta property="og:image:alt" content="${esc(SOCIAL_CARD_ALT)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(pageTitle)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${esc(socialImage)}">
<meta name="twitter:image:alt" content="${esc(SOCIAL_CARD_ALT)}">
<style>${THEME_CSS}</style>
${analyticsTag}
</head><body>
<a class="skip" href="#main">Skip to content</a>
<header class="site"><div class="wrap">
  <a class="brand" href="${(options.mode ?? "app") === "app" ? "/app" : "/"}">
    ${brandMark({ size: 30 })}
    <span>LedgerHound<small> · Elastic Banana</small></span>
  </a>
  <nav class="main${(options.mode ?? "app") === "public" ? " public" : ""}" aria-label="Primary">${nav}${sessionLink}</nav>
</div></header>
${options.banner ?? ""}
<main id="main"><div class="wrap">
${(options.mode ?? "app") === "app" ? `<div class="note" style="margin-bottom:16px">${esc(options.merchantName)} · network <strong>${esc(options.network)}</strong></div>` : ""}
${options.body}
</div></main>
<footer class="site"><div class="wrap">
  <div>LedgerHound · an <a href="${ELASTIC_BANANA_URL}">Elastic Banana</a> product. It never holds, controls or moves money.</div>
  <div class="row" style="gap:16px">${footerLinks}</div>
</div></footer>
</body></html>`;
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return "";
  }
}

/** A standalone document for pages that should not carry the workspace chrome (login, errors). */
export function minimalLayout(options: { title: string; body: string; admin?: boolean }): string {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(options.title)} · LedgerHound</title>
<meta name="robots" content="noindex,nofollow">
<meta name="theme-color" content="#16402F">
<link rel="icon" href="${FAVICON_DATA_URI}">
<style>${THEME_CSS}
body{display:flex;flex-direction:column;min-height:100vh}
.auth-shell{flex:1;display:flex;align-items:center;justify-content:center;padding:40px 20px}
.auth-card{width:100%;max-width:420px}
</style>
</head><body>
<header class="site"><div class="wrap"><a class="brand" href="/">${brandMark({ size: 30 })}<span>LedgerHound<small> · Elastic Banana</small></span></a></div></header>
<main class="auth-shell" id="main"><div class="auth-card">${options.body}</div></main>
<footer class="site"><div class="wrap"><div>LedgerHound · an <a href="${ELASTIC_BANANA_URL}">Elastic Banana</a> product.</div><div><a href="/demo">Public demonstration</a></div></div></footer>
</body></html>`;
}
