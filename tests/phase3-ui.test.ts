/**
 * Phase 3: the public surface and the demonstration's read-only boundary.
 *
 * Two properties are load-bearing and are pinned here:
 *
 *   1. The public demonstration renders the *same* persisted record as the workspace, and it
 *      renders it without the admin affordances (no approval form), without the operator's
 *      identity, and without the internal journal. Evidence being available to the application
 *      is not a reason to publish all of it.
 *   2. An unauthenticated visitor cannot reach the workspace, and every mutating route refuses
 *      them — asserted against the real router, not against a list of strings.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { brandMark, brandMarkInner, architectureDiagram, FAVICON_SVG } from "../src/api/brand.ts";
import { investigationDetailPage } from "../src/api/pages.ts";
import type { InvestigationDetailInput, PageContext } from "../src/api/pages.ts";
import { dispositionTone, prettyDisposition } from "../src/api/landing.ts";
import { handleRequest } from "../src/api/router.ts";
import { buildServices } from "../src/worker/services.ts";
import type { Env } from "../src/worker/settings.ts";
import { MERCHANT_ID, TEST_MINT, WALLET, policy, seedCase } from "./helpers/investigation-fixture.ts";
import type { SqliteD1 } from "./helpers/sqlite-d1.ts";

const ADMIN_TOKEN = "test-admin-token-phase3";

function envFor(db: SqliteD1): Env {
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
        priceAssetId: (entry as { priceAssetId?: string }).priceAssetId,
      })),
    ),
    ADMIN_TOKEN,
    INGEST_ENABLED: "0",
    INVESTIGATIONS_ENABLED: "0",
  } as unknown as Env;
}

const PUBLIC_CTX: PageContext = {
  merchantName: "Elastic Banana Studio",
  network: "devnet",
  admin: false,
  walletAddress: WALLET,
  mode: "public",
};

const ADMIN_CTX: PageContext = { ...PUBLIC_CTX, admin: true, mode: "app" };

/** A finding whose disposition needs a human, so the approval affordance would render. */
function detailInput(): InvestigationDetailInput {
  return {
    investigation: {
      id: "inv:test:1",
      state: "awaiting_approval",
      stateDescription: "Waiting for a person to approve the recommended allocation.",
      exceptionId: "exc:test:1",
      exceptionKind: "unidentified_payment",
      reasonCodes: "reference_missing",
      paymentId: "pay:test:1",
      signature: "5gJmvqye3QMpc2pdiFtRycbq8jJTidvmMfGGnRsyAYfjMzC49Un9c",
      network: "devnet",
      assetLabel: "test USD (devnet)",
      assetNote: "Self-issued Devnet test token. Not USDC, no monetary value.",
      amount: "300000000 base units (6 dp)",
      valueUsd: "$300.00",
      blockTimeIso: "2026-12-08T19:58:59.000Z",
      memo: "INV-2026-1003",
      trigger: "exception_new",
      attempts: 1,
      turns: 6,
      toolCalls: 5,
      priceCalls: 1,
      costMicros: 119246,
      createdAt: "2026-12-08T20:00:00.000Z",
      finishedAt: "2026-12-08T20:00:30.000Z",
      model: "anthropic/claude-sonnet-5.5",
      provider: "openrouter",
      deferReason: null,
      error: null,
    },
    finding: {
      summary: "A 300.00 payment arrived with no reference; two open invoices fit within tolerance.",
      facts: [{ statement: "The transfer carried no Solana Pay reference.", evidenceRef: "payment:pay:test:1" }],
      inferences: [],
      candidateInvoices: [
        { invoiceId: "inv:1003", invoiceNumber: "INV-2026-1003", outstandingCents: "30000", assessment: "exact within tolerance" },
      ],
      uncertainty: "Nothing on chain ties the payment to either invoice.",
      missingInformation: ["a payer reference"],
      recommendedAction: { kind: "allocate", invoiceId: "inv:1003", amountCents: "30000", rationale: "amount matches exactly" },
      approvalRequired: true,
      approvalReason: "Only a human may choose between two plausible invoices.",
      disposition: "awaiting_approval",
      schemaVersion: "ledgerhound.finding.v1",
      raw: '{"summary":"…"}',
    },
    proposal: {
      id: "prop:1",
      state: "awaiting_approval",
      kind: "allocate",
      amountCents: 30000,
      invoiceId: "inv:1003",
      invoiceNumber: "INV-2026-1003",
      rationale: "Amount matches within tolerance.",
      gateJson: '{"permitted":true,"requiresHumanApproval":true,"reasons":["unreferenced_payment"]}',
      decidedBy: "Hank Demo",
      decidedAt: "2026-12-08T20:05:00.000Z",
      decisionNote: "I recognised the payer.",
      allocationId: "alloc:1",
      decisions: [{ decision: "approved", decidedBy: "Hank Demo", note: "I recognised the payer.", at: "2026-12-08T20:05:00.000Z" }],
    },
    events: [
      { seq: 1, at: "2026-12-08T20:00:00.000Z", type: "investigation.enqueued", summary: "Exception discovered", detailJson: "{}" },
      { seq: 2, at: "2026-12-08T20:00:01.000Z", type: "tool.called", summary: "get_historical_price → 6 samples", detailJson: "{\"tool\":\"get_historical_price\",\"ok\":true}" },
      { seq: 3, at: "2026-12-08T20:00:30.000Z", type: "proposal.awaiting_approval", summary: "Waiting for a human", detailJson: "{}" },
    ],
    evidence: [
      {
        id: "ev:1",
        at: "2026-12-08T20:00:02.000Z",
        kind: "market_price",
        sourceRef: "price:solana:1796759951",
        endpoint: "/coins/solana/market_chart/range",
        asOfUnix: 1796759951,
        payloadJson: JSON.stringify({ samples: [{ asOfUnix: 1796759951, priceUsdMicros: "60320300" }], assessment: "ok" }),
        sha256: "a".repeat(64),
      },
    ],
    explorerUrl: "https://explorer.solana.com/tx/5gJmvqye?cluster=devnet",
    solscanUrl: "https://solscan.io/tx/5gJmvqye?cluster=devnet",
    journalEntries: [{ action: "allocation.applied", detailJson: '{"invoiceId":"inv:1003"}', createdAt: "2026-12-08T20:05:00.000Z" }],
    requestId: "inv:test:1",
  };
}

test("the public timeline hides the approval form, the operator's name and the journal", () => {
  const html = investigationDetailPage(PUBLIC_CTX, detailInput());
  assert.ok(html.includes("How LedgerHound investigated this payment"), "public framing");
  assert.ok(html.includes("CoinGecko"), "the market evidence is shown to the public");
  assert.ok(html.includes("the merchant"), "a decision is attributed to the merchant");
  assert.ok(!html.includes("Hank Demo"), "the operator's name must not be published");
  assert.ok(!html.includes('name="decision"'), "no approval control on a public page");
  assert.ok(!html.includes("Journal entries from this case"), "the internal journal stays internal");
  assert.ok(!html.includes("inv:test:1"), "internal investigation identifiers are not published");
});

test("the workspace timeline keeps the approval form and the identity of the approver", () => {
  const html = investigationDetailPage(ADMIN_CTX, detailInput());
  assert.ok(html.includes('name="decision"'), "the approval control is present");
  assert.ok(html.includes("Hank Demo"), "the approver is recorded by name");
  assert.ok(html.includes("Journal entries from this case"), "the journal is available to the merchant");
});

test("an unauthenticated visitor cannot reach the workspace or mutate anything", async () => {
  const db = (await seedCase()).db;
  const services = buildServices(envFor(db));
  const cases: Array<[string, string, number]> = [
    ["GET", "/app", 401],
    ["GET", "/app/invoices", 401],
    ["GET", "/app/attention", 401],
    ["POST", "/api/ingest", 401],
    ["POST", "/api/investigations/run", 401],
    ["POST", "/app/invoices", 401],
  ];
  for (const [method, path, expected] of cases) {
    const response = await handleRequest(
      new Request(`https://ledgerhound.test${path}`, { method, ...(method === "POST" ? { body: "{}" } : {}) }),
      services,
    );
    assert.equal(response.status, expected, `${method} ${path}`);
  }
});

test("the public pages are served without a credential", async () => {
  const db = (await seedCase()).db;
  const services = buildServices(envFor(db));
  for (const path of ["/", "/demo", "/favicon.svg", "/api/version", "/api/health"]) {
    const response = await handleRequest(new Request(`https://ledgerhound.test${path}`), services);
    assert.equal(response.status, 200, `GET ${path}`);
  }
});

test("the demonstration never publishes the admin token", async () => {
  const db = (await seedCase()).db;
  const services = buildServices(envFor(db));
  for (const path of ["/", "/demo"]) {
    const body = await (await handleRequest(new Request(`https://ledgerhound.test${path}`), services)).text();
    assert.ok(!body.includes(ADMIN_TOKEN), `${path} must not leak the admin token`);
  }
});

test("workspace paths from earlier phases redirect instead of 404ing", async () => {
  const db = (await seedCase()).db;
  const services = buildServices(envFor(db));
  const response = await handleRequest(new Request("https://ledgerhound.test/investigations"), services);
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("location"), "/app/investigations");
});

test("the brand assets are well-formed SVG", () => {
  for (const svg of [brandMark({ size: 30 }), brandMarkInner(), architectureDiagram(), FAVICON_SVG]) {
    assert.ok(svg.trimStart().startsWith("<svg") || svg.trimStart().startsWith("<rect>") || svg.includes("<rect"), "drawable");
    assert.ok(!svg.includes("NaN"), "no NaN coordinates");
    assert.ok(!svg.includes("undefined"), "no undefined attributes");
  }
  assert.ok(brandMark().includes("aria-label=\"LedgerHound\""), "the mark is labelled for screen readers");
});

test("dispositions are translated for a non-technical reader", () => {
  assert.equal(prettyDisposition("auto_resolved"), "reconciled automatically");
  assert.equal(prettyDisposition("awaiting_approval"), "needs your approval");
  assert.equal(prettyDisposition("something_new"), "something new");
  assert.equal(dispositionTone("auto_resolved"), "ok");
  assert.equal(dispositionTone("awaiting_approval"), "warn");
  assert.equal(dispositionTone("unsupported_asset"), "bad");
});
