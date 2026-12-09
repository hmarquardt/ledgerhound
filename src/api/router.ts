/**
 * HTTP surface.
 *
 * Access rules:
 *   - public: the payment request page, its QR image, health and version;
 *   - admin (token via cookie or bearer): every other page and every write.
 * There is no public write path and no way to sign a transaction from here.
 */

import { all, first } from "../db/d1.ts";
import type { D1Like } from "../db/d1.ts";
import {
  conservation,
  countOpenExceptions,
  getEvidence,
  getException,
  getInvoice,
  getInvoiceByReference,
  getPayment,
  listCustomers,
  listExceptions,
  listInvoices,
  listJournal,
  listPayments,
  listValuations,
} from "../db/queries.ts";
import type { ExceptionRow, InvoiceRow, JournalRow, PaymentView } from "../db/rows.ts";
import { insertCustomer, insertInvoice, recordToolCall } from "../db/store.ts";
import { explorerUrl, solscanUrl } from "../core/solana.ts";
import { parseDecimal } from "../core/money.ts";
import { deriveInvoiceReference } from "../core/refs.ts";
import { invokeTool, toolManifest } from "../agent/tools.ts";
import type { ToolContext } from "../agent/types.ts";
import { decideProposal } from "../agent/investigation/approval.ts";
import { runSweep } from "../agent/investigation/service.ts";
import { getProposalForInvestigation, inferenceUsageRollup, listInvestigations } from "../db/investigations.ts";
import { investigationDetailView, investigationsView } from "./investigationViews.ts";
import { runPipeline } from "../pipeline/run.ts";
import type { Services } from "../worker/services.ts";
import { ConfigError } from "../worker/settings.ts";
import { esc, shortKey, usd } from "./html.ts";
import {
  agentPage,
  errorPage,
  exceptionsPage,
  invoiceDetailPage,
  invoicesPage,
  journalPage,
  loginPage,
  newInvoicePage,
  overviewPage,
  paymentDetailPage,
  paymentsPage,
  publicPayPage,
} from "./pages.ts";
import type { PageContext } from "./pages.ts";
import { qrSvg } from "./qr.ts";
import { redactSecretsInText } from "../core/redact.ts";
import { probeSolanaEgress } from "./diagnostics.ts";
import { analyticsClientJs } from "./analytics.ts";
import {
  SOCIAL_CARD_PATH,
  canonicalOrigin,
  isIndexablePath,
  isPreviewHost,
  robotsTxt,
  securityHeaders,
  sitemapXml,
  versionPayload,
} from "./site.ts";
import { FAVICON_SVG, brandMark } from "./brand.ts";
import { landingPage } from "./landing.ts";
import {
  demoBanner,
  demoExceptionsView,
  demoIndexPage,
  demoInvestigationView,
  demoInvestigationsView,
  demoInvoiceDetailView,
  demoInvoicesView,
  demoJournalView,
  demoNoticeText,
  demoPageContext,
  demoPaymentDetailView,
  demoPaymentsView,
  loadDemoIndex,
} from "./demo.ts";
import { attentionView } from "./attention.ts";
import { notFoundHtml } from "./pages.ts";
import { EXPENSIVE_POLICY, LOGIN_POLICY, WRITE_POLICY, consume } from "./rateLimit.ts";
import type { RateLimitPolicy } from "./rateLimit.ts";

/**
 * Workspace paths that existed before Phase 3 and are referenced in earlier documentation and
 * screenshots. They redirect permanently rather than 404, so an old link still lands somewhere
 * true; nothing public depends on them.
 */
const LEGACY_APP_REDIRECTS: Readonly<Record<string, string>> = {
  "/invoices": "/app/invoices",
  "/invoices/new": "/app/invoices/new",
  "/payments": "/app/payments",
  "/exceptions": "/app/attention",
  "/investigations": "/app/investigations",
  "/journal": "/app/journal",
  "/agent": "/app/agent",
};

/** Brand assets served by the Worker so they exist even without a static-assets binding. */
function svgAsset(path: string): Response {
  const body =
    path === "/favicon.svg"
      ? FAVICON_SVG
      : brandMark({ size: 512, title: "LedgerHound" }).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
  return new Response(body, {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      ...securityHeaders({ kind: "asset", cacheControl: "public, max-age=86400" }),
    },
  });
}

/**
 * The 404 page.
 *
 * A stranger who mistypes a URL is a visitor, not an error: the page keeps the brand, the inline
 * favicon and working links, and carries no canonical link and no analytics (WPS-18). Private
 * routes answer 401 instead, so a 404 never confirms that a case exists.
 */
function notFoundPage(services: Services): string {
  return notFoundHtml({
    merchantName: services.settings.merchantName,
    network: services.settings.network,
    originUrl: services.settings.publicBaseUrl ?? undefined,
  });
}

const COOKIE = "lh_admin";

/** Date the indexable content last changed; honest, and updated only when that is true. */
const SITEMAP_LASTMOD = "2026-12-09";

/**
 * Response helpers.
 *
 * Every response leaves through one of these, and each one attaches the full security header set
 * (`src/api/site.ts`). The default is `noindex`: a page that forgets to declare itself public is
 * treated as private, which is the only safe direction for an application that renders a
 * merchant's books.
 */
interface ResponseOptions {
  /** Public, canonical, indexable page: drops `X-Robots-Tag: noindex` and allows analytics. */
  readonly indexable?: boolean;
  readonly cacheControl?: string;
  readonly headers?: Record<string, string>;
}

function html(body: string, status = 200, options: ResponseOptions = {}): Response {
  const indexable = options.indexable === true;
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      ...securityHeaders({
        kind: "document",
        noindex: !indexable,
        cacheControl: options.cacheControl ?? (indexable ? "no-transform, max-age=0, must-revalidate" : "no-store"),
      }),
      ...(options.headers ?? {}),
    },
  });
}

function json(body: unknown, status = 200, options: ResponseOptions = {}): Response {
  return new Response(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...securityHeaders({ kind: "data", noindex: options.indexable !== true, cacheControl: "no-store" }),
      ...(options.headers ?? {}),
    },
  });
}

/** Crawler files, the analytics client and the release manifest. */
function textResponse(body: string, contentType: string, cacheControl: string): Response {
  return new Response(body, {
    headers: {
      "content-type": contentType,
      ...securityHeaders({ kind: "asset", cacheControl }),
    },
  });
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

function isAdmin(request: Request, services: Services): boolean {
  const expected = services.settings.adminToken;
  if (!expected) return false;
  const bearer = request.headers.get("authorization");
  if (bearer && bearer.startsWith("Bearer ") && timingSafeEqual(bearer.slice(7), expected)) return true;
  const cookie = readCookie(request, "__Host-" + COOKIE) ?? readCookie(request, COOKIE);
  return cookie !== null && timingSafeEqual(cookie, expected);
}

/**
 * The session cookie.
 *
 * `__Host-` is used on HTTPS because the prefix is enforced by the browser: a cookie with that
 * name must be Secure, must be path `/`, and must not carry a Domain, which makes it impossible
 * for a related subdomain to set or overwrite it. Local development over http cannot satisfy the
 * prefix, so it falls back to the unprefixed name and both are accepted on read.
 */
function sessionCookieName(request: Request): string {
  try {
    return new URL(request.url).protocol === "https:" ? "__Host-lh_admin" : COOKIE;
  } catch {
    return COOKIE;
  }
}

/** Cloudflare always sets CF-Connecting-IP; the constant keeps a missing header from disabling limits. */
function clientKey(request: Request): string {
  return request.headers.get("cf-connecting-ip") ?? "unknown";
}

/**
 * CSRF defence for state-changing requests.
 *
 * The session cookie is `SameSite=Strict`, so a cross-site form post does not carry it in the first
 * place; this is the second, independent check. A browser always sends `Origin` (and modern
 * browsers send `Sec-Fetch-Site`) on a mutation, so a mismatch is a cross-site attempt and not a
 * curious user. A request with neither header is a non-browser client, which must prove itself
 * with a Bearer token rather than an ambient cookie.
 */
function isSameOriginMutation(request: Request): boolean {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return false;
  const originHeader = request.headers.get("origin");
  if (originHeader !== null) {
    try {
      return new URL(originHeader).origin === new URL(request.url).origin;
    } catch {
      return false;
    }
  }
  const bearer = request.headers.get("authorization");
  return bearer !== null && bearer.startsWith("Bearer ");
}

/** Consumes one unit of a budget; returns a 429 response when the budget is spent. */
async function enforceRateLimit(
  services: Services,
  request: Request,
  policy: RateLimitPolicy,
  wantsHtml: boolean,
): Promise<Response | null> {
  const decision = await consume(services.db, policy, services.nowSeconds());
  if (decision.allowed) return null;
  const headers = { "retry-after": String(Math.max(1, decision.retryAfterSeconds)) };
  const message = `Too many requests. Try again in ${Math.max(1, Math.ceil(decision.retryAfterSeconds / 60))} minute(s).`;
  if (wantsHtml) return html(errorPage(429, message), 429, { headers });
  return json({ error: "rate_limited", message }, 429, { headers });
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Decodes a path segment, refusing anything that could escape its own segment. A malformed
 * escape sequence is returned unchanged so the lookup simply fails instead of throwing.
 */
function safeDecode(segment: string): string {
  try {
    const decoded = decodeURIComponent(segment);
    return decoded.includes("/") ? segment : decoded;
  } catch {
    return segment;
  }
}

function pageContext(services: Services, admin: boolean): PageContext {
  return {
    merchantName: services.settings.merchantName,
    network: services.settings.network,
    admin,
    walletAddress: services.settings.walletAddress,
    originUrl: canonicalOrigin(services.settings, "https://localhost"),
    analyticsSiteId: services.settings.cflabSiteId,
    mode: "app",
    // The workspace is never indexable and never instrumented.
    indexable: false,
  };
}

function paymentRequestUri(services: Services, invoice: InvoiceRow): string {
  const mint = (JSON.parse(invoice.accepted_mints_json) as string[])[0] ?? "native:SOL";
  const outstanding = Math.max(invoice.amount_due_cents - invoice.paid_cents, 0) / 100;
  const params = new URLSearchParams();
  params.set("amount", outstanding.toFixed(2));
  if (mint !== "native:SOL") params.set("spl-token", mint.replace("spl:", ""));
  params.set("reference", invoice.reference);
  params.set("label", services.settings.merchantName);
  params.set("message", `${invoice.invoice_number} · ${invoice.memo_label}`);
  return `solana:${services.settings.walletAddress}?${params.toString()}`;
}

/**
 * HTTP entry point.
 *
 * HEAD is served as GET with the body stripped: crawlers, link checkers and uptime monitors use
 * it, and answering a HEAD with a login redirect would make a healthy public page look private.
 */
export async function handleRequest(request: Request, services: Services): Promise<Response> {
  if (request.method.toUpperCase() !== "HEAD") return route(request, services);
  const response = await route(
    new Request(request.url, { method: "GET", headers: request.headers }),
    services,
  );
  return new Response(null, { status: response.status, headers: response.headers });
}

async function route(request: Request, services: Services): Promise<Response> {
  // Canonical origin for this request, resolved once: `PUBLIC_BASE_URL` wins so a preview
  // deployment keeps the production canonical, and the request origin is the fallback.
  const origin = canonicalOrigin(services.settings, request.url);
  const canonicalHost = (() => {
    try {
      return new URL(origin).host;
    } catch {
      return "";
    }
  })();
  // WPS-03: the collector is inert on preview hosts. A workers.dev deployment is a preview even
  // when it is the canonical origin for the metadata, so it never emits the tag.
  const onPreviewHost = canonicalHost.endsWith(".workers.dev") || isPreviewHost(services.settings, request.url);
  const analyticsSiteId = onPreviewHost ? null : services.settings.cflabSiteId;
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  const admin = isAdmin(request, services);

  try {
    if (path === "/api/health") {
      return json({ ok: true, network: services.settings.network, merchant: services.settings.merchantId });
    }

    // --- public ---------------------------------------------------------
    const payMatch = /^\/pay\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
    if (payMatch && method === "GET") {
      const invoice = await getInvoiceByReference(services.db, payMatch[1] as string);
      if (!invoice) return html(errorPage(404, "No payment request with that reference."), 404);
      const disabled = services.settings.paymentRequestsDisabled;
      return html(
        publicPayPage({
          merchantName: services.settings.merchantName,
          network: services.settings.network,
          invoiceNumber: invoice.invoice_number,
          amountDueCents: invoice.amount_due_cents,
          outstandingCents: Math.max(invoice.amount_due_cents - invoice.paid_cents, 0),
          status: invoice.status,
          solanaPayUri: disabled ? "" : paymentRequestUri(services, invoice),
          qrPath: `/pay/${invoice.reference}/qr.svg`,
          acceptedMints: JSON.parse(invoice.accepted_mints_json) as string[],
          paymentRequestsDisabled: disabled,
          demoNotice: demoNoticeText(services.settings),
        }),
      );
    }

    const qrMatch = /^\/pay\/([1-9A-HJ-NP-Za-km-z]{32,44})\/qr\.svg$/.exec(path);
    if (qrMatch && method === "GET") {
      if (services.settings.paymentRequestsDisabled) {
        return new Response("Payment requests are disabled for this completed demonstration.", {
          status: 410,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            ...securityHeaders({ kind: "data", noindex: true, cacheControl: "no-store" }),
          },
        });
      }
      const invoice = await getInvoiceByReference(services.db, qrMatch[1] as string);
      if (!invoice) return new Response("not found", { status: 404 });
      return new Response(qrSvg(paymentRequestUri(services, invoice)), {
        headers: {
          "content-type": "image/svg+xml",
          ...securityHeaders({ kind: "asset", noindex: true, cacheControl: "no-store" }),
        },
      });
    }

    // --- public site ----------------------------------------------------
    // These routes are reachable without a credential by design: a landing page, a read-only
    // demonstration, and the brand assets. Nothing here can write.
    if (path === "/favicon.svg" || path === "/brand-mark.svg") {
      return svgAsset(path);
    }
    // Crawler contract, release manifest and the first-party analytics client.
    if (path === "/robots.txt" && method === "GET") {
      return textResponse(robotsTxt(origin), "text/plain; charset=utf-8", "public, max-age=300, no-transform");
    }
    if (path === "/sitemap.xml" && method === "GET") {
      return textResponse(sitemapXml(origin, SITEMAP_LASTMOD), "application/xml; charset=utf-8", "public, max-age=300, no-transform");
    }
    if ((path === "/version.json" || path === "/api/version") && method === "GET") {
      return json(versionPayload(services.settings, services.nowIso()));
    }
    if (path === "/assets/analytics.js" && method === "GET") {
      // Served even when no Site is registered: the tag is absent, so nothing calls it, and a 404
      // here would look like a broken page rather than an unconfigured one.
      return textResponse(analyticsClientJs(), "text/javascript; charset=utf-8", "public, max-age=3600");
    }
    if (path === "/" && method === "GET") {
      const merchant = await services.merchantPromise;
      const index = await loadDemoIndex(services);
      const featured = index.investigations.find((item) => item.summary && item.priceCalls > 0) ?? index.investigations.find((item) => item.summary) ?? null;
      return html(
        landingPage({
          merchantName: merchant.display_name,
          network: services.settings.network,
          admin,
          originUrl: origin,
          analyticsSiteId: analyticsSiteId,
          indexable: !onPreviewHost,
          demoEnabled: true,
          banner: services.settings.network === "mainnet-beta" ? demoBanner(services.settings) : undefined,
          proof: {
            payments: index.payments.length,
            investigations: index.investigations.length,
            marketEvidence: index.marketEvidenceCount,
            model: index.model,
            fromDemoData: index.payments.length > 0 || index.investigations.length > 0,
          },
          featured: featured
            ? {
                id: featured.id,
                paymentSummary: featured.valueCents === null ? `An unvalued ${featured.exceptionKind ?? "payment"} needed explaining` : `A ${usd(featured.valueCents)} payment needed explaining`,
                disposition: featured.disposition ?? featured.state,
                model: featured.model ?? index.model,
                turns: featured.turns,
                toolCalls: featured.toolCalls,
                costUsd: `$${(featured.costMicros / 1_000_000).toFixed(4)}`,
                summary: featured.summary ?? "",
                usedMarketData: featured.priceCalls > 0,
              }
            : null,
        }),
        200,
        { indexable: !onPreviewHost },
      );
    }
    if (path === "/demo" || path.startsWith("/demo/")) {
      if (method !== "GET") {
        return json({ error: "method_not_allowed", message: "The public demonstration is strictly read-only." }, 405, {
          headers: { allow: "GET, HEAD" },
        });
      }
      const demoOpts = { originUrl: origin, pathname: path, analyticsSiteId, indexable: !onPreviewHost };
      if (path === "/demo") {
        const index = await loadDemoIndex(services);
        return html(demoIndexPage(services, demoPageContext(services, demoOpts), index), 200, {
          indexable: !onPreviewHost,
        });
      }
      if (path === "/demo/invoices") {
        return html(await demoInvoicesView(services, demoOpts), 200, { indexable: !onPreviewHost });
      }
      const demoInvoiceMatch = /^\/demo\/invoices\/([A-Za-z0-9:._%-]{3,200})$/.exec(path);
      if (demoInvoiceMatch) {
        const view = await demoInvoiceDetailView(services, safeDecode(demoInvoiceMatch[1] as string), demoOpts);
        if (!view.found) return html(notFoundPage(services), 404);
        return html(view.html, 200, { indexable: !onPreviewHost });
      }
      if (path === "/demo/payments") {
        return html(await demoPaymentsView(services, demoOpts), 200, { indexable: !onPreviewHost });
      }
      const demoPaymentMatch = /^\/demo\/payments\/([A-Za-z0-9:._%-]{3,240})$/.exec(path);
      if (demoPaymentMatch) {
        const view = await demoPaymentDetailView(services, safeDecode(demoPaymentMatch[1] as string), demoOpts);
        if (!view.found) return html(notFoundPage(services), 404);
        return html(view.html, 200, { indexable: !onPreviewHost });
      }
      if (path === "/demo/exceptions") {
        return html(await demoExceptionsView(services, demoOpts), 200, { indexable: !onPreviewHost });
      }
      if (path === "/demo/investigations") {
        return html(await demoInvestigationsView(services, demoOpts), 200, { indexable: !onPreviewHost });
      }
      const demoInvestigationMatch = /^\/demo\/investigations\/([A-Za-z0-9:._%-]{3,300})$/.exec(path);
      if (demoInvestigationMatch) {
        const view = await demoInvestigationView(services, safeDecode(demoInvestigationMatch[1] as string), demoOpts);
        if (!view.found) return html(notFoundPage(services), 404);
        return html(view.html, 200, { indexable: !onPreviewHost });
      }
      if (path === "/demo/journal") {
        return html(await demoJournalView(services, demoOpts), 200, { indexable: !onPreviewHost });
      }
      return html(notFoundPage(services), 404);
    }
    // Old workspace links keep working: they are documented and screenshotted.
    if (method === "GET" && LEGACY_APP_REDIRECTS[path]) {
      return new Response(null, { status: 308, headers: { location: LEGACY_APP_REDIRECTS[path] as string } });
    }

    if (path === "/login" || path === "/logout") {
      if (path === "/login" && method === "GET") return html(loginPage());
      if (path === "/login" && method === "POST") {
        const form = new URLSearchParams(await request.text());
        const token = form.get("token") ?? "";
        const expected = services.settings.adminToken;
        if (!expected) return html(loginPage("No admin token is configured for this deployment."), 403);
        const limited = await enforceRateLimit(services, request, LOGIN_POLICY(clientKey(request)), true);
        if (limited) return limited;
        if (!timingSafeEqual(token, expected)) return html(loginPage("That token is not correct."), 401);
        return new Response(null, {
          status: 303,
          headers: {
            location: "/",
            "set-cookie": `${sessionCookieName(request)}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200`,
          },
        });
      }
      if (path === "/logout") {
        return new Response(null, {
          status: 303,
          headers: { location: "/", "set-cookie": `${sessionCookieName(request)}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` },
        });
      }
    }

    if (!admin) {
      if (path.startsWith("/api/")) return json({ error: "unauthorized" }, 401);
      // Only the workspace is a private surface. An unknown public path is a 404, not a login
      // prompt, so a monitor or a crawler is told the truth about a URL that does not exist.
      if (!path.startsWith("/app")) return html(notFoundPage(services), 404);
      return html(loginPage("Sign in to view the merchant workspace."), 401);
    }

    // CSRF: an authenticated, state-changing request must have come from this origin (or from a
    // Bearer-authenticated client). Independent of the SameSite=Strict cookie by design.
    if (!isSameOriginMutation(request)) {
      if (path.startsWith("/api/")) return json({ error: "cross_origin_request_rejected" }, 403);
      return html(errorPage(403, "That request did not come from LedgerHound."), 403);
    }

    // --- merchant workspace ---------------------------------------------
    if (path === "/app" && method === "GET") return html(await overviewView(services));
    if (path === "/app/invoices" && method === "GET") {
      const merchant = await services.merchantPromise;
      return html(invoicesPage(pageContext(services, true), await listInvoices(services.db, merchant.id, 100)));
    }
    if (path === "/app/invoices/new" && method === "GET") return html(await newInvoiceView(services));
    if (path === "/app/invoices" && method === "POST") return createInvoice(request, services);
    const invoiceMatch = /^\/app\/invoices\/([A-Za-z0-9:._%-]{3,200})$/.exec(path);
    if (invoiceMatch && method === "GET") return invoiceDetailView(services, safeDecode(invoiceMatch[1] as string));
    if (path === "/app/payments" && method === "GET") {
      const merchant = await services.merchantPromise;
      return html(paymentsPage(pageContext(services, true), await listPayments(services.db, merchant.id, 100)));
    }
    const paymentMatch = /^\/app\/payments\/([A-Za-z0-9:._%-]{3,240})$/.exec(path);
    if (paymentMatch && method === "GET") return paymentDetailView(services, safeDecode(paymentMatch[1] as string));
    if (path === "/app/attention" && method === "GET") return html(await attentionView(services));
    if (path === "/app/exceptions" && method === "GET") return html(await exceptionsView(services));
    if (path === "/app/investigations" && method === "GET") {
      return html(await investigationsView(services, pageContext(services, true)));
    }
    // Investigation ids contain ':' because they are derived from exception and payment
    // keys. A browser may percent-encode those, so the segment is decoded before use —
    // otherwise a legitimate id 404s depending on how the link was written.
    const investigationMatch = /^\/app\/investigations\/([A-Za-z0-9:._%-]{3,300})$/.exec(path);
    if (investigationMatch && method === "GET") {
      const investigationId = safeDecode(investigationMatch[1] as string);
      const view = await investigationDetailView(services, pageContext(services, true), investigationId);
      if (!view.found) return html(errorPage(404, "Investigation not found."), 404);
      return html(view.html);
    }
    const decisionMatch = /^\/app\/investigations\/([A-Za-z0-9:._%-]{3,300})\/decision$/.exec(path);
    if (decisionMatch && method === "POST") {
      const limited = await enforceRateLimit(services, request, WRITE_POLICY(clientKey(request)), true);
      if (limited) return limited;
      return decideFromForm(request, services, safeDecode(decisionMatch[1] as string));
    }
    if (path === "/app/journal" && method === "GET") return html(await journalView(services));
    if (path === "/app/agent" && method === "GET") return html(await agentView(services));

    // --- admin API ------------------------------------------------------
    if (path === "/api/ingest" && method === "POST") {
      if (!services.settings.ingestEnabled) return json({ error: "ingestion disabled" }, 409);
      for (const policy of [WRITE_POLICY(clientKey(request)), EXPENSIVE_POLICY(clientKey(request))]) {
        const limited = await enforceRateLimit(services, request, policy, false);
        if (limited) return limited;
      }
      const merchant = await services.merchantPromise;
      // Deterministic interruption testing. Only honoured when the deployment opts
      // in via INGEST_DEBUG_OVERRIDES=1 (never set in production), so an operator can
      // stop a run mid-pipeline and prove that recovery is clean.
      const debugAllowed = services.settings.ingestDebugOverrides;
      const overrideRpc = debugAllowed ? Number(url.searchParams.get("maxRpcCalls") ?? "") : NaN;
      const overridePrice = debugAllowed ? Number(url.searchParams.get("maxPriceCalls") ?? "") : NaN;
      const summary = await runPipeline(
        {
          db: services.db,
          rpc: services.rpc,
          rpcEndpoint: services.settings.rpcEndpoint,
          coingecko: services.coingecko,
          merchant,
          policy: services.settings.policy,
          limits: {
            maxRpcCalls: Number.isInteger(overrideRpc) && overrideRpc > 0 ? overrideRpc : services.settings.maxRpcCallsPerRun,
            maxPriceCalls:
              Number.isInteger(overridePrice) && overridePrice > 0 ? overridePrice : services.settings.maxPriceCallsPerRun,
          },
        },
        "manual",
      );
      if (request.headers.get("accept")?.includes("text/html")) {
        return new Response(null, { status: 303, headers: { location: "/" } });
      }
      return json(summary);
    }
    if (path === "/api/agent/tools" && method === "GET") return json({ tools: toolManifest() });
    // Deployment diagnostic: can this Worker reach a Solana Devnet endpoint at all? The
    // answer differs from the laptop's, which is the whole point of asking from here.
    if (path === "/api/diagnostics/solana-egress" && method === "GET") {
      if (!admin) return json({ error: "unauthorized" }, 401);
      return json(await probeSolanaEgress(services.settings.rpcEndpoint, services.settings.network));
    }
    // Operator-triggered autonomous pass: identical to what the scheduler runs.
    if (path === "/api/investigations/run" && method === "POST") {
      const limited = await enforceRateLimit(services, request, EXPENSIVE_POLICY(clientKey(request)), false);
      if (limited) return limited;
      const idempotencyKey = request.headers.get("idempotency-key");
      const sweep = await runSweep(services);
      const acceptsHtml = request.headers.get("accept")?.includes("text/html");
      if (acceptsHtml) return new Response(null, { status: 303, headers: { location: "/app/investigations" } });
      return json({ ...sweep, idempotencyKey }, 200);
    }
    if (path === "/api/investigations-json" && method === "GET") {
      const merchant = await services.merchantPromise;
      const rows = await listInvestigations(services.db, merchant.id, 100);
      const usage = await inferenceUsageRollup(services.db);
      return json({
        model: services.settings.openRouterModel,
        providerConfigured: services.provider.configured,
        inference: usage,
        investigations: rows.map((row) => ({
          id: row.id,
          state: row.state,
          exceptionId: row.exception_id,
          paymentId: row.payment_id,
          trigger: row.trigger,
          attempts: row.attempts,
          turnsUsed: row.turns_used,
          toolCallsUsed: row.tool_calls_used,
          priceCallsUsed: row.price_calls_used,
          costMicros: row.cost_micros,
          disposition: row.disposition,
          deferReason: row.defer_reason,
          error: row.error,
          createdAt: row.created_at,
          finishedAt: row.finished_at,
        })),
      });
    }
    // Machine-readable trace of one investigation: the timeline, the finding, the
    // proposal and the evidence, exactly as persisted.
    const traceMatch = /^\/api\/investigations\/([A-Za-z0-9:._%-]{3,300})\.json$/.exec(path);
    if (traceMatch && method === "GET") {
      const merchant = await services.merchantPromise;
      const trace = await investigationTrace(services, merchant.id, safeDecode(traceMatch[1] as string));
      if (!trace) return json({ error: "not found" }, 404);
      return json(trace);
    }
    if (path === "/api/agent/invoke" && method === "POST") {
      const body = (await request.json()) as { tool?: string; args?: unknown };
      if (!body.tool) return json({ error: "tool is required" }, 400);
      const ctx = await toolContext(services);
      const outcome = await invokeTool(ctx, body.tool, body.args ?? {});
      return json({ result: outcome.result, audit: outcome.record }, outcome.result.ok ? 200 : 400);
    }
    // Machine-readable read endpoints for tooling and the agent harness.
    if (path === "/api/payments-json" && method === "GET") {
      const merchant = await services.merchantPromise;
      const rows = await listPayments(services.db, merchant.id, 200);
      return json({
        payments: rows.map((p) => ({
          id: p.id,
          signature: p.signature,
          mint: p.mint,
          amountMinor: p.amount_minor,
          valueCents: p.value_cents,
          state: p.state,
          invoiceNumber: p.invoice_number,
          blockTime: p.block_time,
        })),
      });
    }
    if (path === "/api/exceptions-json" && method === "GET") {
      const merchant = await services.merchantPromise;
      const exceptions = await listExceptions(services.db, merchant.id);
      const payments = await listPayments(services.db, merchant.id, 200);
      return json({
        exceptions: exceptions.map((e) => ({
          id: e.id,
          kind: e.kind,
          status: e.status,
          paymentId: e.payment_id,
          reasonCodes: JSON.parse(e.reason_codes_json),
          openedAt: e.opened_at,
        })),
        payments: payments.map((p) => ({ id: p.id, signature: p.signature, mint: p.mint, valueCents: p.value_cents })),
      });
    }

    if (path === "/api/status" && method === "GET") {
      const merchant = await services.merchantPromise;
      return json(await conservation(services.db, merchant.id));
    }

    // --- exports --------------------------------------------------------
    if (path.startsWith("/export/") && method === "GET") return exportCsv(services, path.slice(8));

    return html(notFoundPage(services), 404);
  } catch (error) {
    if (error instanceof ConfigError) {
      return html(errorPage(500, `Configuration error: ${redactSecretsInText(error.message)}`), 500);
    }
    const message = redactSecretsInText(error instanceof Error ? error.message : String(error));
    if (path.startsWith("/api/")) return json({ error: message }, 500);
    return html(errorPage(500, message), 500);
  }
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

async function overviewView(services: Services): Promise<string> {
  const merchant = await services.merchantPromise;
  const invoices = await listInvoices(services.db, merchant.id, 200);
  const payments = await listPayments(services.db, merchant.id, 200);
  const exceptions = await listExceptions(services.db, merchant.id);
  const stats = await conservation(services.db, merchant.id);
  const lastRun = await first<{ id: string; state: string; started_at: string; stats_json: string | null }>(
    services.db,
    `SELECT id, state, started_at, stats_json FROM ingest_runs ORDER BY started_at DESC LIMIT 1`,
  );
  const policy = services.settings.policy;
  const usingTestToken = policy.acceptedMints.some((mint) => mint.symbol !== "USDC" && mint.mint.kind === "spl");

  // Recent investigator activity, and the two things that genuinely need a human.
  const investigations = await all<{
    id: string;
    state: string;
    disposition: string | null;
    model: string | null;
    turns_used: number;
    tool_calls_used: number;
    price_calls_used: number;
    cost_micros: number;
    payload_json: string | null;
  }>(
    services.db,
    `SELECT i.id, i.state, i.disposition, i.model, i.turns_used, i.tool_calls_used, i.price_calls_used,
            i.cost_micros, f.payload_json
       FROM investigations i LEFT JOIN findings f ON f.investigation_id = i.id
      WHERE i.merchant_id = ? ORDER BY i.updated_at DESC LIMIT 6`,
    merchant.id,
  );
  const waiting = investigations.filter((row) => row.state === "awaiting_approval").length;
  const actions: Array<{ title: string; detail: string; href: string; cta: string }> = [];
  if (waiting > 0) {
    actions.push({
      title: `${waiting} recommendation${waiting === 1 ? "" : "s"} waiting for your decision`,
      detail: "The investigator gathered the evidence and proposed an action. Nothing has been credited yet.",
      href: "/app/attention",
      cta: "Review and decide",
    });
  }
  if (exceptions.length > 0) {
    actions.push({
      title: `${exceptions.length} payment${exceptions.length === 1 ? "" : "s"} LedgerHound could not settle on its own`,
      detail: "Each one has a reason, the evidence behind it, and the investigator's conclusion.",
      href: "/app/attention",
      cta: "See what happened",
    });
  }
  if (!stats.conservationOk) {
    actions.push({
      title: "Accounting check failed",
      detail: "Valued payments no longer equal allocations plus unallocated receipts. This should never happen; it is surfaced rather than hidden.",
      href: "/app/journal",
      cta: "Open the journal",
    });
  }

  return overviewPage(pageContext(services, true), {
    stats: {
      invoices: invoices.length,
      open: invoices.filter((i) => i.status === "open" || i.status === "partially_paid").length,
      paid: invoices.filter((i) => i.status === "paid").length,
      payments: stats.payments,
      exceptions: exceptions.length,
      valuedCents: stats.valuedCents,
      allocatedCents: stats.allocatedCents,
      unallocatedCents: stats.unallocatedCents,
      overpaymentCents: stats.overpaymentCents,
      invoicedCents: stats.invoicedCents,
      paidCents: stats.paidCents,
      conservationOk: stats.conservationOk,
    },
    invoices,
    payments,
    exceptions,
    investigations: investigations.map((row) => {
      let summary: string | null = null;
      if (row.payload_json) {
        try {
          summary = (JSON.parse(row.payload_json) as { summary?: string }).summary ?? null;
        } catch {
          summary = null;
        }
      }
      return {
        id: row.id,
        state: row.state,
        disposition: row.disposition,
        summary,
        model: row.model,
        turns: row.turns_used,
        toolCalls: row.tool_calls_used,
        priceCalls: row.price_calls_used,
        costMicros: row.cost_micros,
      };
    }),
    actions,
    lastRun: lastRun ?? null,
    usingTestToken,
    network: services.settings.network,
  });
}

async function newInvoiceView(services: Services): Promise<string> {
  const merchant = await services.merchantPromise;
  const count = await first<{ c: number }>(services.db, `SELECT COUNT(*) AS c FROM invoices WHERE merchant_id = ?`, merchant.id);
  const year = new Date().getUTCFullYear();
  return newInvoicePage(pageContext(services, true), {
    acceptedMints: services.settings.policy.acceptedMints.map((mint) =>
      mint.mint.kind === "native" ? "native:SOL" : `spl:${mint.mint.address}`,
    ),
    defaultToleranceCents: Number(services.settings.policy.defaultSettlementToleranceCents),
    nextNumber: `INV-${year}-${String((count?.c ?? 0) + 1).padStart(4, "0")}`,
  });
}

async function readBody(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const parsed = (await request.json()) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) out[key] = String(value ?? "");
    return out;
  }
  const form = new URLSearchParams(await request.text());
  const out: Record<string, string> = {};
  for (const [key, value] of form.entries()) out[key] = value;
  return out;
}

async function createInvoice(request: Request, services: Services): Promise<Response> {
  const wantsHtmlEarly = !(request.headers.get("content-type") ?? "").includes("application/json");
  const limited = await enforceRateLimit(services, request, WRITE_POLICY(clientKey(request)), wantsHtmlEarly);
  if (limited) return limited;
  const merchant = await services.merchantPromise;
  const body = await readBody(request);
  const wantsHtml = !(request.headers.get("content-type") ?? "").includes("application/json");

  const invoiceNumber = (body.invoiceNumber ?? "").trim();
  const amount = (body.amount ?? "").trim();
  const memoLabel = (body.memoLabel ?? "").trim();
  const dueAt = (body.dueAt ?? "").trim();
  const acceptedMint = (body.acceptedMints ?? "").trim();
  const toleranceRaw = (body.toleranceCents ?? "0").trim();

  const fail = (message: string): Response => {
    if (wantsHtml) {
      return html(
        newInvoicePage(pageContext(services, true), {
          acceptedMints: services.settings.policy.acceptedMints.map((mint) =>
            mint.mint.kind === "native" ? "native:SOL" : `spl:${mint.mint.address}`,
          ),
          defaultToleranceCents: Number(services.settings.policy.defaultSettlementToleranceCents),
          nextNumber: invoiceNumber || "INV-0001",
          error: message,
        }),
        400,
      );
    }
    return json({ error: message }, 400);
  };

  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,39}$/.test(invoiceNumber)) return fail("invoice number must be 3–40 characters of letters, digits, dot, dash or underscore");
  if (!memoLabel) return fail("a description is required");
  let amountCents: bigint;
  try {
    amountCents = parseDecimal(amount, 2, "reject");
  } catch {
    return fail("amount must be a positive USD value with at most 2 decimals");
  }
  if (amountCents <= 0n) return fail("amount must be greater than zero");
  if (!/^[0-9]{1,6}$/.test(toleranceRaw)) return fail("tolerance must be a whole number of cents");
  const tolerance = BigInt(toleranceRaw);
  if (tolerance > 5000n) return fail("tolerance cannot exceed 5000 cents");

  const allowedMints = services.settings.policy.acceptedMints.map((mint) =>
    mint.mint.kind === "native" ? "native:SOL" : `spl:${mint.mint.address}`,
  );
  const mint = acceptedMint || (allowedMints[0] as string);
  if (!allowedMints.includes(mint)) return fail("that asset is not accepted by the merchant policy");

  const reference = await deriveInvoiceReference({
    network: services.settings.network,
    merchantId: merchant.id,
    invoiceNumber,
  });
  const id = `inv:${merchant.id}:${invoiceNumber}`;
  const now = services.nowIso();
  try {
    await insertInvoice(services.db, {
      id,
      merchantId: merchant.id,
      customerId: body.customerId ?? null,
      invoiceNumber,
      amountDueCents: amountCents,
      reference,
      acceptedMints: [mint],
      memoLabel,
      settlementToleranceCents: tolerance,
      issuedAt: now,
      dueAt: dueAt ? `${dueAt}T00:00:00.000Z` : null,
      now,
    });
  } catch (error) {
    return fail(`could not create invoice: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (wantsHtml) return new Response(null, { status: 303, headers: { location: `/invoices/${encodeURIComponent(id)}` } });
  return json({ id, invoiceNumber, reference, amountCents: amountCents.toString() }, 201);
}

async function invoiceDetailView(services: Services, invoiceId: string): Promise<Response> {
  const merchant = await services.merchantPromise;
  const invoice = await getInvoice(services.db, invoiceId);
  if (!invoice || invoice.merchant_id !== merchant.id) return html(errorPage(404, "Invoice not found."), 404);
  const payments = (await listPayments(services.db, merchant.id, 200)).filter((p) => p.invoice_id === invoice.id);
  const origin = services.settings.publicBaseUrl ?? "";
  return html(
    invoiceDetailPage(pageContext(services, true), {
      invoice,
      payments,
      payUrl: `${origin}/pay/${invoice.reference}`,
      solanaPayUri: services.settings.paymentRequestsDisabled ? "" : paymentRequestUri(services, invoice),
      qrPath: `/pay/${invoice.reference}/qr.svg`,
      paymentRequestsDisabled: services.settings.paymentRequestsDisabled,
    }),
  );
}

async function paymentDetailView(services: Services, paymentId: string): Promise<Response> {
  const merchant = await services.merchantPromise;
  const payment = await getPayment(services.db, paymentId);
  if (!payment || payment.merchant_id !== merchant.id) return html(errorPage(404, "Payment not found."), 404);
  const exceptionRows = await all<ExceptionRow>(
    services.db,
    `SELECT * FROM exceptions WHERE payment_id = ? ORDER BY opened_at DESC LIMIT 1`,
    payment.id,
  );
  const evidence = (await getEvidence(services.db, payment.evidence_id)) as
    | { payload_sha256: string; captured_at: string }
    | null;
  const journal = await all<JournalRow>(
    services.db,
    `SELECT * FROM journal WHERE entity_type = 'payment' AND entity_id = ? ORDER BY seq DESC LIMIT 20`,
    payment.id,
  );
  return html(
    paymentDetailPage(pageContext(services, true), {
      payment,
      exception: exceptionRows[0] ?? null,
      valuations: await listValuations(services.db, payment.id),
      journal,
      explorerUrl: explorerUrl(payment.network as "devnet" | "mainnet-beta", payment.signature),
      solscanUrl: solscanUrl(payment.network as "devnet" | "mainnet-beta", payment.signature),
      evidenceSha: evidence?.payload_sha256 ?? null,
      evidenceCapturedAt: evidence?.captured_at ?? null,
    }),
  );
}

async function exceptionsView(services: Services): Promise<string> {
  const merchant = await services.merchantPromise;
  const exceptions = await listExceptions(services.db, merchant.id);
  const payments = await listPayments(services.db, merchant.id, 200);
  return exceptionsPage(pageContext(services, true), exceptions, payments);
}

async function journalView(services: Services): Promise<string> {
  const merchant = await services.merchantPromise;
  return journalPage(pageContext(services, true), await listJournal(services.db, merchant.id, 200));
}

async function agentView(services: Services): Promise<string> {
  const calls = await all<{
    at: string;
    tool: string;
    ok: number;
    error: string | null;
    result_digest: string;
    evidence_refs_json: string;
    proposal_json: string | null;
  }>(services.env.DB, `SELECT at, tool, ok, error, result_digest, evidence_refs_json, proposal_json FROM agent_tool_calls ORDER BY at DESC LIMIT 50`);
  return agentPage(pageContext(services, true), {
    tools: toolManifest().map((tool) => ({
      name: tool.name,
      description: tool.description,
      spendsApiCredits: tool.spendsApiCredits,
    })),
    calls,
  });
}

async function toolContext(services: Services): Promise<ToolContext> {
  const merchant = await services.merchantPromise;
  return {
    db: services.db,
    merchant,
    policy: services.settings.policy,
    coingecko: services.coingecko,
    rpc: services.rpc,
    nowIso: services.nowIso,
    budget: { priceCalls: 0, maxPriceCalls: 3 },
    runId: null,
    audit: (entry) => recordToolCall(services.db, entry),
  };
}

function csvValue(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toCsv(rows: readonly Record<string, unknown>[], columns: readonly string[]): string {
  const header = columns.join(",");
  const body = rows.map((row) => columns.map((column) => csvValue(row[column])).join(",")).join("\n");
  return `${header}\n${body}\n`;
}

async function exportCsv(services: Services, name: string): Promise<Response> {
  const merchant = await services.merchantPromise;
  const respond = (csv: string, filename: string) =>
    new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      },
    });

  if (name === "invoices.csv") {
    const rows = await all<Record<string, unknown>>(
      services.db,
      `SELECT invoice_number, status, amount_due_cents, paid_cents, tolerance_applied_cents,
              settlement_tolerance_cents, currency, reference, issued_at, due_at, settled_at
         FROM invoices WHERE merchant_id = ? ORDER BY issued_at`,
      merchant.id,
    );
    const shaped = rows.map((row) => ({
      ...row,
      amount_due_usd: usd(Number(row.amount_due_cents)),
      paid_usd: usd(Number(row.paid_cents)),
    }));
    return respond(
      toCsv(shaped, ["invoice_number", "status", "amount_due_cents", "amount_due_usd", "paid_cents", "paid_usd", "tolerance_applied_cents", "settlement_tolerance_cents", "currency", "reference", "issued_at", "due_at", "settled_at"]),
      "ledgerhound-invoices.csv",
    );
  }
  if (name === "payments.csv") {
    const rows = await all<Record<string, unknown>>(
      services.db,
      `SELECT p.signature, p.transfer_index, p.ingest_key, p.network, p.mint, p.mint_decimals, p.amount_minor,
              p.confirmation_status, p.slot, p.block_time, p.value_cents, p.valuation_reason, p.state,
              a.amount_cents AS allocated_cents, p.value_cents - COALESCE(a.amount_cents,0) AS excess_cents,
              i.invoice_number, v.source AS price_source, v.price_as_of_unix, v.skew_seconds
         FROM payments p
         LEFT JOIN allocations a ON a.payment_id = p.id
         LEFT JOIN invoices i ON i.id = a.invoice_id
         LEFT JOIN valuations v ON v.payment_id = p.id
        WHERE p.merchant_id = ?
        ORDER BY p.block_time, p.slot, p.transfer_index`,
      merchant.id,
    );
    return respond(
      toCsv(rows, ["signature", "transfer_index", "ingest_key", "network", "mint", "mint_decimals", "amount_minor", "confirmation_status", "slot", "block_time", "value_cents", "valuation_reason", "state", "allocated_cents", "excess_cents", "invoice_number", "price_source", "price_as_of_unix", "skew_seconds"]),
      "ledgerhound-payments.csv",
    );
  }
  if (name === "journal.csv") {
    const rows = await all<Record<string, unknown>>(
      services.db,
      `SELECT seq, created_at, entity_type, entity_id, action, detail_json FROM journal WHERE merchant_id = ? ORDER BY seq`,
      merchant.id,
    );
    return respond(toCsv(rows, ["seq", "created_at", "entity_type", "entity_id", "action", "detail_json"]), "ledgerhound-journal.csv");
  }
  if (name === "exceptions.csv") {
    const rows = await all<Record<string, unknown>>(
      services.db,
      `SELECT e.id, e.kind, e.status, e.reason_codes_json, e.opened_at, p.signature, p.value_cents, p.mint
         FROM exceptions e JOIN payments p ON p.id = e.payment_id
        WHERE e.merchant_id = ? ORDER BY e.opened_at`,
      merchant.id,
    );
    return respond(toCsv(rows, ["id", "kind", "status", "reason_codes_json", "opened_at", "signature", "value_cents", "mint"]), "ledgerhound-exceptions.csv");
  }
  return json({ error: "unknown export" }, 404);
}

export const __testables = { paymentRequestUri, isAdmin, timingSafeEqual, csvValue, safeDecode };

/**
 * Applies an operator decision from the investigation page.
 *
 * The caller is already authenticated as the admin (the page is behind the token), and
 * the self-declared name is recorded next to that fact rather than instead of it. The
 * accounting effect is decided by `decideProposal`, not by this function.
 */
async function decideFromForm(request: Request, services: Services, investigationId: string): Promise<Response> {
  const merchant = await services.merchantPromise;
  const proposal = await getProposalForInvestigation(services.db, investigationId);
  if (!proposal || proposal.merchant_id !== merchant.id) return html(errorPage(404, "No proposal for that investigation."), 404);

  const body = await readBody(request);
  const decision = body.decision === "approved" ? "approved" : body.decision === "rejected" ? "rejected" : null;
  if (!decision) return html(errorPage(400, "A decision must be approve or reject."), 400);
  const name = (body.decidedBy ?? "").trim();
  if (name.length < 3) return html(errorPage(400, "Your name is required so the decision can be attributed."), 400);

  const result = await decideProposal({
    db: services.db,
    merchantId: merchant.id,
    proposalId: proposal.id,
    decision,
    decidedBy: `operator:${name}`.slice(0, 120),
    note: (body.note ?? "").trim().slice(0, 400) || null,
    policy: services.settings.policy,
    now: services.nowIso(),
  });

  if (!result.ok) {
    const explanation =
      result.reason === "already_decided"
        ? "This proposal has already been decided. Nothing was changed."
        : `The decision was not applied: ${result.reason}. Nothing was credited.`;
    return html(errorPage(409, explanation), 409);
  }

  return new Response(null, {
    status: 303,
    headers: { location: `/app/investigations/${encodeURIComponent(investigationId)}` },
  });
}

/**
 * The persisted trace of one investigation, for tooling and for the report.
 *
 * Deliberately a projection of stored rows: if a step is not in the timeline it cannot
 * appear here, which is what lets a reader treat this as evidence rather than narrative.
 */
async function investigationTrace(services: Services, merchantId: string, investigationId: string): Promise<unknown | null> {
  const row = await first<Record<string, unknown>>(
    services.db,
    `SELECT * FROM investigations WHERE id = ? AND merchant_id = ?`,
    investigationId,
    merchantId,
  );
  if (!row) return null;
  const events = await all<Record<string, unknown>>(
    services.db,
    `SELECT seq, at, type, summary, detail_json FROM investigation_events WHERE investigation_id = ? ORDER BY seq`,
    investigationId,
  );
  const evidence = await all<Record<string, unknown>>(
    services.db,
    `SELECT id, at, kind, source_ref, endpoint, as_of_unix, payload_sha256 FROM investigation_evidence WHERE investigation_id = ? ORDER BY at`,
    investigationId,
  );
  const finding = await first<{ payload_json: string; schema_version: string; validated_at: string }>(
    services.db,
    `SELECT payload_json, schema_version, validated_at FROM findings WHERE investigation_id = ?`,
    investigationId,
  );
  const proposal = await first<Record<string, unknown>>(
    services.db,
    `SELECT * FROM proposals WHERE investigation_id = ?`,
    investigationId,
  );
  const decisions = await all<Record<string, unknown>>(
    services.db,
    `SELECT decision, decided_by, note, policy_id, gate_json, allocation_id, journal_id, at
       FROM proposal_decisions WHERE investigation_id = ? ORDER BY at`,
    investigationId,
  );
  const journal = await all<Record<string, unknown>>(
    services.db,
    `SELECT id, action, detail_json, created_at FROM journal WHERE entity_id = ? ORDER BY seq`,
    row.payment_id,
  );

  return {
    investigation: row,
    events,
    evidence,
    finding: finding ? { ...finding, payload: JSON.parse(finding.payload_json) as unknown } : null,
    proposal,
    decisions,
    journal,
  };
}
