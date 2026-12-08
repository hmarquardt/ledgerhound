import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcile } from "../src/core/reconcile.ts";
import { MAX_SETTLEMENT_TOLERANCE_CENTS, assertPolicyIsSound } from "../src/core/policy.ts";
import type { MerchantPolicy } from "../src/core/policy.ts";
import type { InvoiceRecord, TransferFact, Valuation } from "../src/core/types.ts";

const USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const MERCHANT = "2M7jpeCj4jhuZBfoycTy1zda5BAKK463KSApGYbJpY3t";

function policy(overrides: Partial<MerchantPolicy> = {}): MerchantPolicy {
  return {
    policyId: "tol-policy",
    network: "devnet",
    acceptedMints: [
      {
        mint: { kind: "spl", address: USDC_MINT, decimals: 6, symbol: null },
        symbol: "USDC",
        method: "issuer_peg_usd",
        priceAssetId: null,
      },
    ],
    priceMaxSkewSeconds: 600,
    priceMaxAgeSeconds: 3600,
    minimumConfirmation: "confirmed",
    autoApplyUnreferenced: false,
    unreferencedCandidateWindowCents: 100n,
    defaultSettlementToleranceCents: 0n,
    ...overrides,
  };
}

function invoice(due: bigint, tolerance: bigint): InvoiceRecord {
  return {
    id: "inv-tol",
    invoiceNumber: "INV-TOL",
    merchantId: "m",
    currency: "USD",
    amountDueCents: due,
    reference: "ref-tol",
    acceptedMints: [`spl:${USDC_MINT}`],
    status: "open",
    issuedAt: "2026-12-09T00:00:00.000Z",
    dueAt: null,
    memoLabel: "tolerance test",
    settlementToleranceCents: tolerance,
  };
}

function fact(value: bigint, index = 0): { t: TransferFact; v: Map<string, Valuation> } {
  const ingestKey = `devnet:sig:transfer:${index}`;
  const t: TransferFact = {
    ingestKey,
    transferIndex: index,
    network: "devnet",
    signature: "sig",
    slot: 10 + index,
    blockTime: 1_796_760_000 + index,
    confirmationStatus: "finalized",
    feePayer: "payer",
    fromAccount: "from",
    fromOwner: "customer",
    toAccount: "to",
    toOwner: MERCHANT,
    mint: { kind: "spl", address: USDC_MINT, decimals: 6, symbol: null },
    amountMinor: value * 10_000n,
    decimals: 6,
    referenceCandidates: ["ref-tol"],
    memo: null,
    evidence: { instructionIndex: 0, instructionType: "spl-token.transferChecked", program: "spl-token", tokenAccountIndex: 2 },
  };
  const v: Valuation = {
    status: "valued",
    valueUsdMicros: value * 10_000n,
    valueCents: value,
    price: {
      source: "issuer_peg",
      sourceRef: "test",
      priceUsdMicros: 1_000_000n,
      asOfUnix: 1_796_760_000,
      retrievedAtUnix: 1_796_760_010,
      skewSeconds: 0,
    },
    reasonCode: "price_ok",
    detail: "test",
  };
  return { t, v: new Map([[ingestKey, v]]) };
}

test("a shortfall inside the declared tolerance settles without altering the amount received", () => {
  const { t, v } = fact(499n);
  const run = reconcile({
    runId: "tol-1",
    createdAt: "2026-12-09T00:00:00.000Z",
    policy: policy(),
    invoices: [invoice(500n, 2n)],
    transfers: [t],
    valuations: v,
    alreadyIngested: [],
  });
  const d = run.decisions[0]!;
  assert.equal(d.outcome, "applied_paid");
  assert.deepEqual(d.reasonCodes, ["reference_match", "partial_payment", "settled_within_tolerance"]);
  assert.equal(d.valuation.valueCents, 499n, "value received is never rewritten");
  assert.equal(d.allocation?.amountCents, 499n);
  assert.equal(d.toleranceAppliedCents, 1n);
  assert.equal(d.remainingCents, 1n);
  assert.equal(run.invoiceStates[0]?.status, "paid");
  assert.equal(run.invoiceStates[0]?.paidCents, 499n);
  assert.equal(run.invoiceStates[0]?.toleranceAppliedCents, 1n);
});

test("a shortfall beyond the tolerance stays a partial payment", () => {
  const { t, v } = fact(495n);
  const run = reconcile({
    runId: "tol-2",
    createdAt: "2026-12-09T00:00:00.000Z",
    policy: policy(),
    invoices: [invoice(500n, 2n)],
    transfers: [t],
    valuations: v,
    alreadyIngested: [],
  });
  const d = run.decisions[0]!;
  assert.equal(d.outcome, "applied_partial");
  assert.equal(d.toleranceAppliedCents, 0n);
  assert.equal(d.remainingCents, 5n);
  assert.equal(run.invoiceStates[0]?.status, "partially_paid");
});

test("tolerance never increases credit or hides an overpayment", () => {
  const { t, v } = fact(600n);
  const run = reconcile({
    runId: "tol-3",
    createdAt: "2026-12-09T00:00:00.000Z",
    policy: policy(),
    invoices: [invoice(500n, 10n)],
    transfers: [t],
    valuations: v,
    alreadyIngested: [],
  });
  const d = run.decisions[0]!;
  assert.equal(d.outcome, "applied_overpaid");
  assert.equal(d.allocation?.amountCents, 500n);
  assert.equal(d.excessCents, 100n);
  assert.equal(d.toleranceAppliedCents, 0n);
});

test("unsafe tolerance values are refused by policy validation", () => {
  assert.throws(() => assertPolicyIsSound(policy({ defaultSettlementToleranceCents: -1n })));
  assert.throws(() =>
    assertPolicyIsSound(policy({ defaultSettlementToleranceCents: MAX_SETTLEMENT_TOLERANCE_CENTS + 1n })),
  );
  assert.doesNotThrow(() => assertPolicyIsSound(policy({ defaultSettlementToleranceCents: 25n })));
});

test("two credits in one transaction are two independent payments", () => {
  const a = fact(100n, 0);
  const b = fact(50n, 1);
  const valuations = new Map([...a.v, ...b.v]);
  const run = reconcile({
    runId: "tol-4",
    createdAt: "2026-12-09T00:00:00.000Z",
    policy: policy(),
    invoices: [invoice(500n, 0n)],
    transfers: [a.t, b.t],
    valuations,
    alreadyIngested: [],
  });
  assert.equal(run.decisions.length, 2);
  assert.deepEqual(
    run.decisions.map((d) => d.ingestKey),
    ["devnet:sig:transfer:0", "devnet:sig:transfer:1"],
  );
  assert.equal(run.invoiceStates[0]?.paidCents, 150n);
  assert.equal(run.invoiceStates[0]?.status, "partially_paid");
});
