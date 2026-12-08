/**
 * Agent boundary tests.
 *
 * The boundary's promises are structural, so they are tested structurally:
 *   - unknown tools and malformed arguments are refused, and the attempt is audited;
 *   - the price-credit budget is enforced;
 *   - NO tool changes accounting state;
 *   - proposals are auditable and never executable;
 *   - every call is appended to the audit trail.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { freshDatabase } from "./helpers/sqlite-d1.ts";
import { invokeTool, toolManifest, TOOLS } from "../src/agent/tools.ts";
import type { ToolContext } from "../src/agent/types.ts";
import { recordValuation, recordVerifiedTransfers, upsertMerchant, insertInvoice } from "../src/db/store.ts";
import { listPayments } from "../src/db/queries.ts";
import { buildPolicy } from "../tools/phase0/scenario.ts";
import { deriveInvoiceReference } from "../src/core/refs.ts";
import type { TransferFact, Valuation } from "../src/core/types.ts";
import type { MerchantRow } from "../src/db/rows.ts";

const MERCHANT_ID = "merchant-agent";
const WALLET = "2M7jpeCj4jhuZBfoycTy1zda5BAKK463KSApGYbJpY3t";
const MINT = "21iBJv1vsZc2DNFZ8PWZf5NLzND9CGAmQX9ZDXZGw2Lj";
const NOW = "2026-12-09T12:00:00.000Z";
const policy = buildPolicy({
  testUsdcMint: MINT,
  testUsdcDecimals: 6,
  unsupportedMint: "3v2GntHW7tFjHFhJrL2V4dExMoyyAK7wrbVpNdj3fb4B",
  unsupportedDecimals: 9,
});

interface Harness {
  db: ReturnType<typeof freshDatabase>;
  ctx: ToolContext;
  audits: number;
  paymentId: string;
  exceptionId: string;
  invoiceId: string;
}

async function harness(): Promise<Harness> {
  const db = freshDatabase();
  await upsertMerchant(db, { id: MERCHANT_ID, displayName: "Agent Test", walletAddress: WALLET, network: "devnet", policy, now: NOW });
  const reference = await deriveInvoiceReference({ network: "devnet", merchantId: MERCHANT_ID, invoiceNumber: "INV-A1" });
  const invoiceId = "inv:INV-A1";
  await insertInvoice(db, {
    id: invoiceId, merchantId: MERCHANT_ID, customerId: null, invoiceNumber: "INV-A1",
    amountDueCents: 30000n, reference, acceptedMints: [`spl:${MINT}`], memoLabel: "artwork",
    settlementToleranceCents: 2n, issuedAt: NOW, dueAt: null, now: NOW,
  });

  const fact: TransferFact = {
    ingestKey: "devnet:sigA1:transfer:0", transferIndex: 0, network: "devnet", signature: "sigA1",
    slot: 10, blockTime: 1_796_800_000, confirmationStatus: "finalized", feePayer: "payer",
    fromAccount: "from", fromOwner: "customer", toAccount: "to", toOwner: WALLET,
    mint: { kind: "spl", address: MINT, decimals: 6, symbol: null }, amountMinor: 300_000_000n, decimals: 6,
    referenceCandidates: [], memo: "customer note",
    evidence: { instructionIndex: 0, instructionType: "spl-token.transferChecked", program: "spl-token", tokenAccountIndex: 2 },
  };
  await recordVerifiedTransfers(db, {
    merchantId: MERCHANT_ID, network: "devnet", signature: "sigA1", slot: 10, blockTime: 1_796_800_000,
    confirmationStatus: "finalized", evidenceId: "ev:sigA1", payloadJson: "{}", payloadSha256: "x",
    rpcEndpoint: "scripted", transfers: [fact], now: NOW,
  });
  const valuation: Valuation = {
    status: "valued", valueUsdMicros: 30_000_000n, valueCents: 30000n,
    price: { source: "issuer_peg", sourceRef: "policy", priceUsdMicros: 1_000_000n, asOfUnix: 1_796_800_000, retrievedAtUnix: 1_796_800_010, skewSeconds: 0 },
    reasonCode: "price_ok", detail: "peg",
  };
  const payment = (await listPayments(db, MERCHANT_ID))[0]!;
  await recordValuation(db, { paymentId: payment.id, merchantId: MERCHANT_ID, attempt: 1, valuation, now: NOW });
  db.db
    .prepare(
      `INSERT INTO exceptions (id, merchant_id, payment_id, kind, reason_codes_json, detail_json, status, opened_at, updated_at)
       VALUES ('exc:test', ?, ?, 'unidentified_payment', '["reference_missing"]', '{}', 'open', ?, ?)`,
    )
    .run(MERCHANT_ID, payment.id, NOW, NOW);

  const state = { audits: 0 };
  const ctx: ToolContext = {
    db,
    merchant: (await (await import("../src/db/queries.ts")).getMerchant(db)) as MerchantRow,
    policy,
    coingecko: null,
    rpc: null,
    nowIso: () => NOW,
    budget: { priceCalls: 0, maxPriceCalls: 1 },
    runId: "test-run",
    audit: async () => {
      state.audits += 1;
    },
  };
  return { db, ctx, get audits() { return state.audits; }, paymentId: payment.id, exceptionId: "exc:test", invoiceId };
}

async function counts(db: ReturnType<typeof freshDatabase>) {
  const tables = ["payments", "allocations", "invoices", "exceptions", "journal", "valuations", "evidence"];
  const out: Record<string, number> = {};
  for (const table of tables) {
    const name = table === "evidence" ? "payment_evidence" : table;
    out[name] = (db.db.prepare(`SELECT COUNT(*) AS c FROM ${name}`).get() as { c: number }).c;
  }
  return out;
}

test("the tool surface is bounded and every tool declares a schema", () => {
  const manifest = toolManifest();
  assert.equal(manifest.length, 11);
  for (const tool of manifest) {
    assert.ok(tool.name.length > 0);
    assert.ok(tool.description.length > 20, `${tool.name} needs a real description`);
    assert.equal((tool.inputSchema as { additionalProperties: boolean }).additionalProperties, false);
  }
  assert.deepEqual(
    TOOLS.filter((t) => t.spendsApiCredits).map((t) => t.name).sort(),
    ["get_historical_price", "get_market_quality"],
  );
});

test("unknown tools and malformed arguments are refused and still audited", async () => {
  const h = await harness();
  const unknown = await invokeTool(h.ctx, "delete_everything", {});
  assert.equal(unknown.result.ok, false);
  assert.equal(unknown.result.error, "unknown_tool");

  const badArgs = await invokeTool(h.ctx, "get_invoice", { invoiceId: 42 });
  assert.equal(badArgs.result.ok, false);
  assert.match(badArgs.result.error ?? "", /invoiceId/);

  const extra = await invokeTool(h.ctx, "get_invoice", { invoiceId: "x", shell: "rm -rf /" });
  assert.equal(extra.result.ok, false);
  assert.match(extra.result.error ?? "", /unknown property/);

  assert.equal(h.audits, 3, "refused calls are still recorded");
});

test("no tool changes accounting state", async () => {
  const h = await harness();
  const before = await counts(h.db);
  const calls: Array<[string, Record<string, unknown>]> = [
    ["inspect_exception", { exceptionId: h.exceptionId }],
    ["get_invoice", { invoiceId: h.invoiceId }],
    ["get_transaction_evidence", { paymentId: h.paymentId }],
    ["get_token_identity", { mint: MINT }],
    ["find_candidate_invoices", { paymentId: h.paymentId }],
    ["evaluate_settlement_policy", { paymentId: h.paymentId, invoiceId: h.invoiceId }],
    ["propose_reconciliation", { paymentId: h.paymentId, invoiceId: h.invoiceId, rationale: "amount matches the open invoice exactly" }],
    ["request_human_review", { paymentId: h.paymentId, question: "Please confirm this payment belongs to INV-A1." }],
  ];
  for (const [tool, args] of calls) {
    const outcome = await invokeTool(h.ctx, tool, args);
    assert.equal(outcome.result.ok, true, `${tool} should succeed: ${outcome.result.error ?? ""}`);
    assert.ok(outcome.result.evidenceRefs.length > 0, `${tool} must return evidence references`);
  }
  const after = await counts(h.db);
  assert.deepEqual(after, before, "the investigation surface must not write accounting rows");
});

test("a proposal is auditable, bounded and requires human approval", async () => {
  const h = await harness();
  const outcome = await invokeTool(h.ctx, "propose_reconciliation", {
    paymentId: h.paymentId,
    invoiceId: h.invoiceId,
    rationale: "exact amount and asset match; no reference was supplied by the payer",
  });
  assert.equal(outcome.result.ok, true);
  const proposal = outcome.proposal;
  assert.ok(proposal);
  assert.equal(proposal.requiresHumanApproval, true);
  assert.equal(proposal.kind, "allocate");
  assert.equal(proposal.amountCents, "30000");
  assert.equal(proposal.policyId, policy.policyId);
  assert.ok(proposal.evidenceRefs.includes(`payment:${h.paymentId}`));

  // The proposal is a recommendation: the invoice is untouched.
  const invoice = h.db.db.prepare("SELECT paid_cents, status FROM invoices WHERE id = ?").get(h.invoiceId) as { paid_cents: number; status: string };
  assert.equal(invoice.paid_cents, 0);
  assert.equal(invoice.status, "open");
});

test("market-data tools honour the credit budget and degrade honestly without a key", async () => {
  const h = await harness();
  const noKey = await invokeTool(h.ctx, "get_historical_price", { assetId: "solana", aroundUnix: 1_796_800_000 });
  assert.equal(noKey.result.ok, false);
  assert.match(noKey.result.error ?? "", /not configured/);

  const budgeted = await invokeTool(
    { ...h.ctx, coingecko: { marketChartRange: async () => { throw new Error("should not be called"); } } as never, budget: { priceCalls: 1, maxPriceCalls: 1 } },
    "get_market_quality",
    { assetId: "solana" },
  );
  assert.equal(budgeted.result.ok, false);
  assert.equal(budgeted.result.error, "budget_exceeded");
});

test("settlement policy evaluation reflects the invoice tolerance without applying it", async () => {
  const h = await harness();
  const outcome = await invokeTool(h.ctx, "evaluate_settlement_policy", { paymentId: h.paymentId, invoiceId: h.invoiceId });
  assert.equal(outcome.result.ok, true);
  const data = outcome.result.data as { wouldCreditCents: number; remainingAfterCents: number; settlesWithinTolerance: boolean };
  assert.equal(data.wouldCreditCents, 30000);
  assert.equal(data.remainingAfterCents, 0);
  assert.equal(data.settlesWithinTolerance, false);
});
