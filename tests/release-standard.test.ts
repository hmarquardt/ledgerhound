/**
 * Phase 3.1: the Elastic Banana release standard, asserted against the real router.
 *
 * Each test here corresponds to a WPS requirement that a future change could silently break — a
 * missing favicon on the 404, a canonical that keeps the UTM query, a private route that forgets
 * `noindex`, a security header dropped from a new response helper, a login that can be brute
 * forced. They run against the Worker's actual responses, not against template strings.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { handleRequest } from "../src/api/router.ts";
import { buildServices } from "../src/worker/services.ts";
import type { Env } from "../src/worker/settings.ts";
import { MERCHANT_ID, WALLET, policy, seedCase } from "./helpers/investigation-fixture.ts";
import type { SqliteD1 } from "./helpers/sqlite-d1.ts";

const ADMIN_TOKEN = "test-admin-token-release";
const ORIGIN = "https://ledgerhound.example";

function envFor(db: SqliteD1, overrides: Partial<Env> = {}): Env {
  return {
    DB: db as never,
    MERCHANT_ID,
    MERCHANT_NAME: "Elastic Banana Studio",
    MERCHANT_WALLET: WALLET,
    NETWORK: "devnet",
    POLICY_ID: policy.policyId,
    DEFAULT_TOLERANCE_CENTS: policy.defaultSettlementToleranceCents.toString(),
    ACCEPTED_MINTS_JSON: JSON.stringify(
      policy.acceptedMints.map((entry) => ({
        mint: entry.mint.kind === "spl" ? `spl:${entry.mint.address}` : "native:SOL",
        decimals: entry.mint.decimals,
        symbol: entry.symbol,
        method: entry.method,
        priceAssetId: (entry as { priceAssetId?: string | null }).priceAssetId ?? null,
      })),
    ),
    ADMIN_TOKEN,
    INGEST_ENABLED: "0",
    INVESTIGATIONS_ENABLED: "0",
    PUBLIC_BASE_URL: ORIGIN,
    DEPLOY_COMMIT: "a1b2c3d4e5f6",
    ...overrides,
  } as unknown as Env;
}

async function servicesWith(overrides: Partial<Env> = {}): Promise<ReturnType<typeof buildServices>> {
  const { db } = await seedCase();
  return buildServices(envFor(db, overrides));
}

function req(path: string, init: RequestInit = {}): Request {
  return new Request(`${ORIGIN}${path}`, init);
}

async function body(response: Response): Promise<string> {
  return response.text();
}

test("every HTML document carries the encoded inline SVG favicon (WPS-01)", async () => {
  const services = await servicesWith();
  const documents: Array<[string, Request]> = [
    ["/", req("/")],
    ["/demo", req("/demo")],
    ["/app", req("/app")],
    ["/login", req("/login")],
    ["404", req("/no-such-page")],
  ];
  for (const [label, request] of documents) {
    const html = await body(await handleRequest(request, services));
    const favicon = /href="(data:image\/svg\+xml,[^"]+)"/.exec(html)?.[1];
    assert.ok(favicon, `${label} must declare an inline SVG favicon`);
    assert.ok(!/["<>]/.test(favicon.replace(/^data:image\/svg\+xml,/, "")), `${label} favicon must be percent-encoded`);
    const decoded = decodeURIComponent(favicon.replace("data:image/svg+xml,", ""));
    assert.ok(decoded.startsWith("<svg") && decoded.includes('xmlns="http://www.w3.org/2000/svg"'), `${label} favicon must decode to an SVG with xmlns`);
    assert.ok(Buffer.byteLength(decoded) <= 1024, `${label} favicon must stay under 1 KiB decoded`);
    for (const forbidden of ["<script", "<image", "<filter", "<foreignObject", "@import", "href="]) {
      assert.ok(!decoded.includes(forbidden), `${label} favicon must not contain ${forbidden}`);
    }
  }
});

test("public pages declare canonical, OG, X Card and index directives (WPS-07..WPS-11)", async () => {
  const services = await servicesWith();
  for (const path of ["/", "/demo"]) {
    const html = await body(await handleRequest(req(`${path}?utm_source=x&utm_medium=y`), services));
    assert.ok(html.includes(`<link rel="canonical" href="${ORIGIN}${path}">`), `${path} canonical must be absolute, clean and query-free`);
    assert.ok(html.includes(`property="og:url" content="${ORIGIN}${path}"`), `${path} og:url must equal the canonical`);
    assert.ok(
      html.includes(`property="og:image" content="${ORIGIN}/og.png?v=`),
      `${path} og:image must be absolute on the canonical origin`,
    );
    for (const tag of ["og:type", "og:site_name", "og:title", "og:description", "og:image:width", "og:image:height", "og:image:alt"]) {
      assert.ok(html.includes(`property="${tag}"`), `${path} must emit ${tag}`);
    }
    assert.ok(html.includes('property="og:image:width" content="1200"'), `${path} og:image:width must be 1200`);
    assert.ok(html.includes('property="og:image:height" content="630"'), `${path} og:image:height must be 630`);
    for (const tag of ["twitter:card", "twitter:title", "twitter:description", "twitter:image", "twitter:image:alt"]) {
      assert.ok(html.includes(`name="${tag}"`), `${path} must emit ${tag}`);
    }
    assert.ok(/<meta name="robots" content="index/.test(html), `${path} must be indexable`);
    assert.ok(!html.includes("utm_source"), `${path} must not echo the campaign query in the document`);
    const response = await handleRequest(req(path), services);
    assert.ok(!(response.headers.get("x-robots-tag") ?? "").includes("noindex"), `${path} must not send X-Robots-Tag: noindex`);
  }
});

test("private and unknown routes are noindex and never instrumented (WPS-11, WPS-18)", async () => {
  const services = await servicesWith({ CFLAB_SITE_ID: "as_TEST0000000000000001" });
  for (const [path, status] of [["/app", 401], ["/login", 200], ["/missing", 404]] as const) {
    const response = await handleRequest(req(path), services);
    assert.equal(response.status, status, `${path} status`);
    assert.ok((response.headers.get("x-robots-tag") ?? "").includes("noindex"), `${path} must send X-Robots-Tag: noindex`);
    const html = await body(response);
    assert.ok(!html.includes("data-lh-analytics"), `${path} must not load the collector`);
    assert.ok(!html.includes('rel="canonical"'), `${path} must not declare a canonical URL`);
  }
});

test("robots.txt, sitemap.xml and version.json are public and honest (WPS-11, WPS-26)", async () => {
  const services = await servicesWith();
  const robots = await handleRequest(req("/robots.txt"), services);
  assert.equal(robots.status, 200);
  const robotsBody = await body(robots);
  assert.ok(robotsBody.includes(`Sitemap: ${ORIGIN}/sitemap.xml`), "robots must advertise the sitemap");
  for (const needle of ["Disallow: /app", "Disallow: /api/", "Disallow: /pay/"]) {
    assert.ok(robotsBody.includes(needle), `robots must contain ${needle}`);
  }

  const sitemap = await handleRequest(req("/sitemap.xml"), services);
  assert.equal(sitemap.status, 200);
  const sitemapBody = await body(sitemap);
  assert.ok(sitemapBody.includes("<urlset"), "sitemap must be a urlset");
  assert.ok(sitemapBody.includes(`<loc>${ORIGIN}/</loc>`), "sitemap must list the landing page");
  assert.ok(sitemapBody.includes(`<loc>${ORIGIN}/demo</loc>`), "sitemap must list the demonstration");
  assert.ok(!/\/app|\/api|\/pay/.test(sitemapBody), "sitemap must not list private routes");

  const version = await handleRequest(req("/version.json"), services);
  assert.equal(version.status, 200);
  const payload = JSON.parse(await body(version)) as Record<string, unknown>;
  assert.equal(payload.commit, "a1b2c3d4e5f6", "version.json must identify the exact commit");
  assert.equal(payload.network, "devnet");
  assert.ok(!JSON.stringify(payload).includes(ADMIN_TOKEN), "version.json must never carry a credential");
});

test("every response carries the strict header set (WPS-20)", async () => {
  const services = await servicesWith();
  for (const path of ["/", "/demo", "/app", "/api/health", "/robots.txt", "/version.json", "/favicon.svg", "/missing"]) {
    const response = await handleRequest(req(path), services);
    const headers = response.headers;
    const csp = headers.get("content-security-policy") ?? "";
    assert.ok(csp.includes("default-src 'none'"), `${path} must set a default-src`);
    assert.ok(csp.includes("script-src 'self'"), `${path} must restrict scripts to self`);
    assert.ok(csp.includes("img-src 'self' data:"), `${path} must allow data: images for the favicon`);
    assert.ok(csp.includes("frame-ancestors 'none'"), `${path} must refuse framing`);
    assert.ok(!csp.includes("unsafe-eval"), `${path} must not allow eval`);
    assert.ok(!/\s\*\s|http:\/\//.test(csp), `${path} must not use wildcard or http origins`);
    assert.equal(headers.get("x-content-type-options"), "nosniff", `${path} nosniff`);
    assert.equal(headers.get("x-frame-options"), "DENY", `${path} DENY`);
    assert.equal(headers.get("referrer-policy"), "strict-origin-when-cross-origin", `${path} referrer`);
    assert.ok((headers.get("permissions-policy") ?? "").includes("camera=()"), `${path} permissions`);
    // Third-party origins are an allowlist, not a habit: the Cloudflare edge-injected RUM beacon is
    // the only external script, and the collector plus that beacon the only external connections.
    const externalOrigins = [...csp.matchAll(/https:\/\/([a-z0-9.-]+)/g)].map((match) => match[1]);
    const unexpected = externalOrigins.filter(
      (host) => !["static.cloudflareinsights.com", "analytics.aismallbizguru.com", "cloudflareinsights.com"].includes(host as string),
    );
    assert.deepEqual(unexpected, [], `${path} allows no unexpected third-party origin`);
    assert.ok((headers.get("strict-transport-security") ?? "").includes("max-age=31536000"), `${path} hsts`);
  }
});

test("the analytics collector is emitted only where it belongs (WPS-03, WPS-04)", async () => {
  const site = "as_TEST0000000000000001";
  const withSite = await servicesWith({ CFLAB_SITE_ID: site });
  const landing = await body(await handleRequest(req("/?utm_source=a"), withSite));
  assert.ok(landing.includes("data-lh-analytics"), "the landing page must load the collector when a Site exists");
  assert.ok(landing.includes(`data-site="${site}"`), "the tag must carry the Site ID");
  assert.ok(landing.includes("https://analytics.aismallbizguru.com/collect"), "the tag must carry the collector endpoint");
  assert.ok(!/<script>(?![^<]*src=)/.test(landing), "no inline script may be introduced (CSP: script-src 'self')");

  const withoutSite = await servicesWith({ CFLAB_SITE_ID: "" });
  assert.ok(!(await body(await handleRequest(req("/"), withoutSite))).includes("data-lh-analytics"), "no Site means no collector");

  const preview = await servicesWith({
    CFLAB_SITE_ID: site,
    PUBLIC_BASE_URL: "https://ledgerhound.someone.workers.dev",
  });
  const previewLanding = await body(await handleRequest(req("/"), preview));
  assert.ok(!previewLanding.includes("data-lh-analytics"), "a workers.dev preview must never load the collector");
});

test("a cross-origin mutation is refused even with a valid session (WPS-22)", async () => {
  const services = await servicesWith();
  const crossOrigin = await handleRequest(
    req("/app/invoices", {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}`, origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ invoiceNumber: "INV-EVIL-1", amount: "10.00" }),
    }),
    services,
  );
  assert.equal(crossOrigin.status, 403, "a foreign origin must be refused");

  const sameOrigin = await handleRequest(
    req("/app/invoices", {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}`, origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ invoiceNumber: "INV-CSRF-OK-1", amount: "10.00", memoLabel: "test" }),
    }),
    services,
  );
  assert.notEqual(sameOrigin.status, 403, "a same-origin request must not be refused for CSRF");
});

test("login attempts are rate limited durably (WPS-22)", async () => {
  const services = await servicesWith();
  let last: Response | null = null;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    last = await handleRequest(
      req("/login", {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.9" },
        body: "token=wrong-token",
      }),
      services,
    );
  }
  assert.ok(last, "a response is produced");
  assert.equal(last.status, 429, "the eleventh and twelfth attempts must be refused");
  assert.ok(Number(last.headers.get("retry-after") ?? "0") > 0, "a 429 must tell the client when to retry");
});

test("HEAD is served like GET without a body (WPS-26)", async () => {
  const services = await servicesWith();
  const response = await handleRequest(req("/", { method: "HEAD" }), services);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "", "HEAD must not return a body");
  assert.ok(!(response.headers.get("x-robots-tag") ?? "").includes("noindex"), "HEAD must not look private");
});

test("a preview host keeps the production canonical but is never indexed (WPS-09)", async () => {
  // The production origin is the custom domain; this request arrives on the workers.dev preview
  // host. The canonical must still point at production (one identity), while the page itself must
  // be noindex and uninstrumented.
  const services = await servicesWith({
    PUBLIC_BASE_URL: "https://ledgerhound.elasticbanana.com",
    CFLAB_SITE_ID: "as_TEST0000000000000001",
  });
  const previewRequest = new Request("https://ledgerhound.hmrq.workers.dev/");
  const response = await handleRequest(previewRequest, services);
  const html = await body(response);
  assert.ok(html.includes('<link rel="canonical" href="https://ledgerhound.elasticbanana.com/">'), "preview keeps the production canonical");
  assert.ok(/<meta name="robots" content="noindex/.test(html), "preview must be noindex");
  assert.ok((response.headers.get("x-robots-tag") ?? "").includes("noindex"), "preview must send X-Robots-Tag: noindex");
  assert.ok(!html.includes("data-lh-analytics"), "preview must not load the collector");

  // The same route on the production origin is indexable, canonical and instrumented.
  const productionRequest = new Request("https://ledgerhound.elasticbanana.com/");
  const productionHtml = await body(await handleRequest(productionRequest, services));
  assert.ok(/<meta name="robots" content="index/.test(productionHtml), "production must be indexable");
  assert.ok(productionHtml.includes("data-lh-analytics"), "production must load the collector");
});

test("no credential is declared as a plaintext Worker var (guards the 10053 conflict)", async () => {
  // Cloudflare error 10053 ("binding name already in use") is what a plaintext var named like a
  // secret produces: the var and the secret occupy one namespace, so `wrangler deploy` would also
  // silently overwrite the secret with the value committed here. This is the regression guard.
  const raw = readFileSync("wrangler.jsonc", "utf8");
  const stripped = raw
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n")
    .replace(/,(\s*[}\]])/g, "$1");
  const config = JSON.parse(stripped) as { vars?: Record<string, unknown> };
  const forbidden = ["SOLANA_RPC_URL", "ADMIN_TOKEN", "COINGECKO_API_KEY", "OPENROUTER_API_KEY", "CFLAB_SITE_ID_SECRET"];
  for (const name of forbidden) {
    assert.ok(!(config.vars ?? {})[name], `${name} must be a Worker secret, not a var in wrangler.jsonc`);
  }
  // Sanity: the file still parses and still carries the non-secret configuration.
  assert.equal(config.vars?.NETWORK, "devnet");
  assert.ok(typeof config.vars?.PUBLIC_BASE_URL === "string");
});

test("a mainnet deployment refuses to start without an explicit RPC endpoint", async () => {
  // The Devnet default exists so a local run needs no configuration. Carrying that default onto
  // Mainnet would point a money-handling deployment at the wrong cluster whenever the secret was
  // missing — a silent, expensive failure. It must fail closed instead.
  const { db } = await seedCase();
  const base = envFor(db);
  assert.throws(
    () => buildServices({ ...base, NETWORK: "mainnet-beta" } as never),
    /SOLANA_RPC_URL must be set on a mainnet-beta deployment/,
  );
  const configured = buildServices({
    ...base,
    NETWORK: "mainnet-beta",
    SOLANA_RPC_URL: "https://mainnet.invalid.example",
  } as never);
  assert.equal(configured.settings.network, "mainnet-beta");
  assert.equal(configured.settings.rpcEndpoint, "https://mainnet.invalid.example");
});
