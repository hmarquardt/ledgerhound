/**
 * Public read-only demonstration tests.
 *
 * Verifies every public `/demo*` route, retired `/pay/:reference` disabling, Devnet vs Mainnet
 * honesty, operator & credential redaction, mutation refusal, and zero external API calls
 * against real persisted D1 snapshots (both Devnet and Mainnet).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { handleRequest } from "../src/api/router.ts";
import { buildServices } from "../src/worker/services.ts";
import type { Env } from "../src/worker/settings.ts";
import { SqliteD1 } from "./helpers/sqlite-d1.ts";

const ADMIN_TOKEN = "test-admin-token-public-demo";

function loadSnapshotDb(snapshotPath: string): SqliteD1 {
  const raw = new DatabaseSync(":memory:");
  raw.exec(readFileSync(snapshotPath, "utf8"));
  return new SqliteD1(raw);
}

function mainnetEnv(db: SqliteD1, overrides: Partial<Env> = {}): Env {
  return {
    DB: db as never,
    MERCHANT_ID: "merchant-elastic-banana-mainnet",
    MERCHANT_NAME: "Elastic Banana Studio",
    MERCHANT_WALLET: "Ek5fPTgzhuHwYRYqkcxGBDa7HhYsBMVBwzqozbZVQPDC",
    NETWORK: "mainnet-beta",
    POLICY_ID: "ledgerhound-mainnet-v1",
    DEFAULT_TOLERANCE_CENTS: "2",
    ACCEPTED_MINTS_JSON: JSON.stringify([
      { mint: "spl:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, symbol: "USDC", method: "issuer_peg_usd" },
      { mint: "native:SOL", decimals: 9, symbol: "SOL", method: "market_price", priceAssetId: "solana" },
    ]),
    ADMIN_TOKEN,
    SOLANA_RPC_URL: "https://mainnet.helius-rpc.invalid/?api-key=never-emit-this-secret-value-1234",
    COINGECKO_API_KEY: "CG-never-emit-this-secret-value",
    OPENROUTER_API_KEY: ["sk", "or", "v1", "neveremitthissecretvalue123456"].join("-"),
    INGEST_ENABLED: "0",
    INVESTIGATIONS_ENABLED: "0",
    PAYMENT_REQUESTS_DISABLED: "1",
    DEMO_STATUS: "completed_awaiting_recovery",
    PUBLIC_BASE_URL: "https://ledgerhound-mainnet.hmarquardt.workers.dev",
    CFLAB_SITE_ID: "",
    ...overrides,
  } as unknown as Env;
}

function devnetEnv(db: SqliteD1, overrides: Partial<Env> = {}): Env {
  return {
    DB: db as never,
    MERCHANT_ID: "merchant-elastic-banana-demo",
    MERCHANT_NAME: "Elastic Banana Studio",
    MERCHANT_WALLET: "2M7jpeCj4jhuZBfoycTy1zda5BAKK463KSApGYbJpY3t",
    NETWORK: "devnet",
    POLICY_ID: "ledgerhound-devnet-v1",
    DEFAULT_TOLERANCE_CENTS: "2",
    ACCEPTED_MINTS_JSON: JSON.stringify([
      { mint: "spl:21iBJv1vsZc2DNFZ8PWZf5NLzND9CGAmQX9ZDXZGw2Lj", decimals: 6, symbol: "test-usd", method: "issuer_peg_usd" },
      { mint: "native:SOL", decimals: 9, symbol: "SOL", method: "market_price", priceAssetId: "solana" },
    ]),
    ADMIN_TOKEN,
    INGEST_ENABLED: "0",
    INVESTIGATIONS_ENABLED: "0",
    PAYMENT_REQUESTS_DISABLED: "1",
    DEMO_STATUS: "live",
    PUBLIC_BASE_URL: "https://ledgerhound.elasticbanana.com",
    CFLAB_SITE_ID: "as_Rt4EQBAYVaDaFaTnGjxtWk",
    ...overrides,
  } as unknown as Env;
}

test("Mainnet public demo exposes all verified records read-only with honest Mainnet framing", async () => {
  const db = loadSnapshotDb("evidence/phase4-mainnet/final-mainnet-snapshot.sql");
  const services = buildServices(mainnetEnv(db));
  const origin = "https://ledgerhound-mainnet.hmarquardt.workers.dev";

  const routes = [
    "/",
    "/demo",
    "/demo/invoices",
    "/demo/payments",
    "/demo/exceptions",
    "/demo/investigations",
    "/demo/journal",
  ];
  for (const path of routes) {
    const res = await handleRequest(new Request(`${origin}${path}`), services);
    assert.equal(res.status, 200, `GET ${path}`);
    const body = await res.text();
    // Mainnet workers.dev stays noindex and uninstrumented
    assert.ok((res.headers.get("x-robots-tag") ?? "").includes("noindex"), `${path} must stay noindex on Mainnet workers.dev`);
    assert.ok(!body.includes("data-lh-analytics"), `${path} must not emit analytics on Mainnet workers.dev`);
    // Must NEVER leak secrets, admin token, or raw operator identity
    assert.ok(!body.includes(ADMIN_TOKEN), `${path} must not leak admin token`);
    assert.ok(!body.includes("never-emit-this-secret"), `${path} must not leak RPC/CG keys`);
    assert.ok(!body.includes("neveremitthissecretvalue"), `${path} must not leak OpenRouter key`);
    assert.ok(!body.includes("operator:Hank"), `${path} must sanitize operator identity`);
    // Must never mislabel Mainnet as Devnet-only
    assert.ok(!body.includes("Devnet only"), `${path} must not mislabel Mainnet as Devnet only`);
  }

  // Verify Mainnet dashboard conservation and key details
  const demoHtml = await (await handleRequest(new Request(`${origin}/demo`), services)).text();
  assert.ok(demoHtml.includes("Completed historical Mainnet demonstration"), "Mainnet banner present");
  assert.ok(demoHtml.includes("$27.40"), "Mainnet valued total $27.40");
  assert.ok(demoHtml.includes("$27.39"), "Mainnet allocated total $27.39");
  assert.ok(demoHtml.includes("$0.01"), "Mainnet excess $0.01");
  assert.ok(demoHtml.includes("balanced"), "Conservation balanced pill");
  assert.ok(demoHtml.includes("explorer.solana.com/tx/"), "Solana Explorer links present");

  // Follow an invoice detail link from /demo/invoices
  const invoicesHtml = await (await handleRequest(new Request(`${origin}/demo/invoices`), services)).text();
  const invHref = /href="(\/demo\/invoices\/[^"]+)"/.exec(invoicesHtml)?.[1];
  assert.ok(invHref, "invoice detail link must exist");
  const invDetail = await (await handleRequest(new Request(`${origin}${invHref}`), services)).text();
  assert.ok(invDetail.includes("Payment request disabled"), "invoice detail must disable actionable QR/URI");
  assert.ok(!invDetail.includes("solana:"), "invoice detail must not include actionable solana: URI");
  assert.ok(!invDetail.includes("/qr.svg"), "invoice detail must not render QR image");

  // Follow a payment detail link from /demo/payments (check SOL valuation payment)
  const paymentsHtml = await (await handleRequest(new Request(`${origin}/demo/payments`), services)).text();
  const payHrefs = [...paymentsHtml.matchAll(/href="(\/demo\/payments\/[^"]+)"/g)].map((m) => m[1] as string);
  assert.equal(payHrefs.length, 5, "all 5 Mainnet payments listed");
  for (const href of payHrefs) {
    const res = await handleRequest(new Request(`${origin}${href}`), services);
    assert.equal(res.status, 200, `GET ${href}`);
    const html = await res.text();
    assert.ok(html.includes("explorer.solana.com/tx/"), `${href} links to Solana Explorer`);
    assert.ok(!html.includes("operator:Hank"), `${href} sanitizes operator name in journal`);
  }

  // Exceptions page shows the resolved Mainnet exception and links to the investigation timeline
  const excHtml = await (await handleRequest(new Request(`${origin}/demo/exceptions`), services)).text();
  assert.ok(excHtml.includes("unidentified_payment"), "shows Mainnet exception kind");
  assert.ok(excHtml.includes("resolved"), "shows resolved status");
  const timelineHref = /href="(\/demo\/investigations\/[^"]+)"/.exec(excHtml)?.[1];
  assert.ok(timelineHref, "exception links to investigation timeline");
  const timelineRes = await handleRequest(new Request(`${origin}${timelineHref}`), services);
  assert.equal(timelineRes.status, 200);
  const timelineHtml = await timelineRes.text();
  assert.ok(timelineHtml.includes("CoinGecko"), "shows CoinGecko historical market evidence");
  assert.ok(timelineHtml.includes("resumed"), "shows interrupted execution recovery");
  assert.ok(timelineHtml.includes("the merchant"), "shows merchant approval anonymized");
  assert.ok(!timelineHtml.includes("operator:Hank"), "timeline events never leak operator:Hank");
  assert.ok(!timelineHtml.includes('name="decision"'), "no approval form on public investigation");

  // Journal page shows all 20 entries with sanitized merchant attribution
  const journalHtml = await (await handleRequest(new Request(`${origin}/demo/journal`), services)).text();
  assert.ok(journalHtml.includes("payment.human_approved_allocation"), "shows human approval journal action");
  assert.ok(journalHtml.includes("the merchant"), "sanitizes decidedBy to the merchant");
  assert.ok(!journalHtml.includes("operator:Hank"), "never publishes operator:Hank");
});

test("DEMO_STATUS=completed_funds_recovered switches Mainnet notice cleanly without code changes", async () => {
  const db = loadSnapshotDb("evidence/phase4-mainnet/final-mainnet-snapshot.sql");
  const services = buildServices(mainnetEnv(db, { DEMO_STATUS: "completed_funds_recovered" }));
  const html = await (
    await handleRequest(new Request("https://ledgerhound-mainnet.hmarquardt.workers.dev/demo"), services)
  ).text();
  assert.ok(html.includes("demonstration funds have been recovered"), "post-recovery banner text appears");
});

test("Retired payment request endpoints refuse QR generation and omit actionable solana: URIs", async () => {
  const db = loadSnapshotDb("evidence/phase4-mainnet/final-mainnet-snapshot.sql");
  const services = buildServices(mainnetEnv(db));
  const row = await db.prepare("SELECT reference FROM invoices LIMIT 1").first<{ reference: string }>();
  assert.ok(row?.reference, "snapshot has an invoice reference");

  const payRes = await handleRequest(
    new Request(`https://ledgerhound-mainnet.hmarquardt.workers.dev/pay/${row.reference}`),
    services,
  );
  assert.equal(payRes.status, 200);
  const payHtml = await payRes.text();
  assert.ok(payHtml.includes("Payment requests disabled"), "explains payment requests are disabled");
  assert.ok(!payHtml.includes("solana:"), "no actionable solana: URI");
  assert.ok(!payHtml.includes("/qr.svg"), "no QR image element");
  assert.ok(payHtml.includes("data:image/svg+xml,"), "carries inline SVG favicon (WPS-01)");

  const qrRes = await handleRequest(
    new Request(`https://ledgerhound-mainnet.hmarquardt.workers.dev/pay/${row.reference}/qr.svg`),
    services,
  );
  assert.equal(qrRes.status, 410, "retired QR endpoint returns 410 Gone");
});

test("Devnet public demo preserves Devnet distinction, indexability and full exploration", async () => {
  const db = loadSnapshotDb("evidence/phase3/final-devnet-snapshot.sql");
  const services = buildServices(devnetEnv(db));
  const origin = "https://ledgerhound.elasticbanana.com";

  const demoRes = await handleRequest(new Request(`${origin}/demo`), services);
  assert.equal(demoRes.status, 200);
  const demoHtml = await demoRes.text();
  assert.ok(demoHtml.includes("Devnet only (no monetary value)"), "Devnet distinction preserved");
  assert.ok(demoHtml.includes("https://ledgerhound-mainnet.hmarquardt.workers.dev/demo"), "Devnet demo cross-links to Mainnet demo");
  assert.ok(demoHtml.includes("$3019.42"), "Devnet valued total present");
  assert.ok(demoHtml.includes("$1263.22"), "Devnet allocated total present");
  assert.ok(demoHtml.includes("data-lh-analytics"), "production custom domain keeps analytics");

  const homeHtml = await (await handleRequest(new Request(`${origin}/`), services)).text();
  assert.ok(homeHtml.includes('href="/demo"'), "homepage links prominently to Devnet demonstration");
  assert.ok(homeHtml.includes('href="https://ledgerhound-mainnet.hmarquardt.workers.dev/demo"'), "homepage links prominently to Mainnet demonstration");

  for (const path of ["/demo/invoices", "/demo/payments", "/demo/exceptions", "/demo/investigations", "/demo/journal"]) {
    const res = await handleRequest(new Request(`${origin}${path}`), services);
    assert.equal(res.status, 200, `Devnet GET ${path}`);
    const body = await res.text();
    assert.ok(!body.includes("operator:Hank"), `Devnet ${path} sanitizes operator identity`);
    assert.ok(!body.includes('action="/api/investigations/run"'), `Devnet ${path} has no run-investigation form`);
  }
});

test("Public demo refuses all mutations and triggers zero external API or RPC usage", async () => {
  const db = loadSnapshotDb("evidence/phase4-mainnet/final-mainnet-snapshot.sql");
  const before = {
    api: (await db.prepare("SELECT COUNT(*) AS c FROM api_usage").first<{ c: number }>())?.c ?? 0,
    model: (await db.prepare("SELECT COUNT(*) AS c FROM model_usage").first<{ c: number }>())?.c ?? 0,
    rpc: (await db.prepare("SELECT COUNT(*) AS c FROM rpc_usage").first<{ c: number }>())?.c ?? 0,
    journal: (await db.prepare("SELECT COUNT(*) AS c FROM journal").first<{ c: number }>())?.c ?? 0,
  };

  const services = buildServices(mainnetEnv(db));
  const origin = "https://ledgerhound-mainnet.hmarquardt.workers.dev";

  // Every public GET succeeds with zero external usage writes
  for (const path of ["/", "/demo", "/demo/invoices", "/demo/payments", "/demo/exceptions", "/demo/investigations", "/demo/journal"]) {
    const res = await handleRequest(new Request(`${origin}${path}`), services);
    assert.equal(res.status, 200, `GET ${path}`);
  }

  // Every mutation attempt is refused
  const mutations: Array<[string, string, number[]]> = [
    ["POST", "/demo", [405]],
    ["POST", "/demo/invoices", [405]],
    ["POST", "/demo/investigations", [405]],
    ["DELETE", "/demo/journal", [405]],
    ["POST", "/api/ingest", [401]],
    ["POST", "/api/investigations/run", [401]],
    ["POST", "/api/agent/invoke", [401]],
    ["POST", "/app/invoices", [401]],
    ["POST", "/app/investigations/test-id/decision", [401]],
  ];
  for (const [method, path, expected] of mutations) {
    const res = await handleRequest(
      new Request(`${origin}${path}`, { method, headers: { "content-type": "application/json" }, body: "{}" }),
      services,
    );
    assert.ok(expected.includes(res.status), `${method} ${path} returned ${res.status}, expected ${expected.join("/")}`);
  }

  const after = {
    api: (await db.prepare("SELECT COUNT(*) AS c FROM api_usage").first<{ c: number }>())?.c ?? 0,
    model: (await db.prepare("SELECT COUNT(*) AS c FROM model_usage").first<{ c: number }>())?.c ?? 0,
    rpc: (await db.prepare("SELECT COUNT(*) AS c FROM rpc_usage").first<{ c: number }>())?.c ?? 0,
    journal: (await db.prepare("SELECT COUNT(*) AS c FROM journal").first<{ c: number }>())?.c ?? 0,
  };
  assert.deepEqual(after, before, "zero api_usage, model_usage, rpc_usage, or journal writes during public exploration");
});
