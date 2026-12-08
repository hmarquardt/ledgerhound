import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcile } from "../src/core/reconcile.ts";
import type { MerchantPolicy } from "../src/core/policy.ts";
import type { InvoiceRecord, MintRef, TransferFact, Valuation } from "../src/core/types.ts";

const USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const MERCHANT = "2M7jpeCj4jhuZBfoycTy1zda5BAKK463KSApGYbJpY3t";

const usdcMint: MintRef = { kind: "spl", address: USDC_MINT, decimals: 6, symbol: null };
const solMint: MintRef = { kind: "native", symbol: "SOL", decimals: 9 };

function policy(): MerchantPolicy {
  return {
    policyId: "test-policy",
    network: "devnet",
    acceptedMints: [
      { mint: usdcMint, symbol: "USDC", method: "issuer_peg_usd", priceAssetId: null },
      { mint: solMint, symbol: "SOL", method: "market_price", priceAssetId: "solana" },
    ],
    priceMaxSkewSeconds: 600,
    priceMaxAgeSeconds: 3600,
    minimumConfirmation: "confirmed",
    autoApplyUnreferenced: false,
    unreferencedCandidateWindowCents: 100n,
    defaultSettlementToleranceCents: 0n,
  };
}

function invoice(
  overrides: Partial<InvoiceRecord> & { id: string; amountDueCents: bigint },
): InvoiceRecord {
  return {
    id: overrides.id,
    invoiceNumber: overrides.invoiceNumber ?? `INV-${overrides.id}`,
    merchantId: "merchant-1",
    currency: "USD",
    amountDueCents: overrides.amountDueCents,
    reference: overrides.reference ?? `ref-${overrides.id}`,
    acceptedMints: overrides.acceptedMints ?? [`spl:${USDC_MINT}`, "native:SOL"],
    status: "open",
    issuedAt: "2026-12-08T00:00:00.000Z",
    dueAt: overrides.dueAt ?? null,
    memoLabel: "test",
    settlementToleranceCents: overrides.settlementToleranceCents ?? 0n,
  };
}

let factCounter = 0;

function fact(overrides: Partial<TransferFact> = {}): TransferFact {
  factCounter += 1;
  return {
    ingestKey: overrides.ingestKey ?? `devnet:sig${factCounter}:transfer:0`,
    transferIndex: 0,
    network: "devnet",
    signature: overrides.signature ?? `sig${factCounter}`,
    slot: overrides.slot ?? 100 + factCounter,
    blockTime: overrides.blockTime ?? 1_796_760_000,
    confirmationStatus: overrides.confirmationStatus ?? "confirmed",
    feePayer: "payer",
    fromAccount: "from-account",
    fromOwner: "customer",
    toAccount: "to-account",
    toOwner: MERCHANT,
    mint: overrides.mint ?? usdcMint,
    amountMinor: overrides.amountMinor ?? 100_000_000n,
    decimals: overrides.decimals ?? 6,
    referenceCandidates: overrides.referenceCandidates ?? [],
    memo: overrides.memo ?? null,
    evidence: {
      instructionIndex: 0,
      instructionType: "spl-token.transferChecked",
      program: "spl-token",
      tokenAccountIndex: 2,
    },
  };
}

function valued(cents: bigint): Valuation {
  return {
    status: "valued",
    valueUsdMicros: cents * 10_000n,
    valueCents: cents,
    price: {
      source: "issuer_peg",
      sourceRef: "test",
      priceUsdMicros: 1_000_000n,
      asOfUnix: 1_796_760_000,
      retrievedAtUnix: 1_796_760_010,
      skewSeconds: 0,
    },
    reasonCode: "price_ok",
    detail: "test valuation",
  };
}

function unpriced(reasonCode: NonNullable<Valuation["reasonCode"]>): Valuation {
  return {
    status: "unpriced",
    valueUsdMicros: null,
    valueCents: null,
    price: null,
    reasonCode,
    detail: "test",
  };
}

function run(options: {
  invoices: InvoiceRecord[];
  transfers: TransferFact[];
  valuations: Map<string, Valuation>;
  alreadyIngested?: string[];
  openingPaidCents?: Map<string, bigint>;
}) {
  return reconcile({
    runId: "test-run",
    createdAt: "2026-12-08T20:00:00.000Z",
    policy: policy(),
    invoices: options.invoices,
    transfers: options.transfers,
    valuations: options.valuations,
    alreadyIngested: options.alreadyIngested ?? [],
    openingPaidCents: options.openingPaidCents ?? new Map(),
  });
}

test("exact referenced payment settles the invoice", () => {
  const target = invoice({ id: "a", amountDueCents: 125_075n, reference: "ref-a" });
  const payment = fact({ referenceCandidates: ["ref-a"], amountMinor: 1_250_750_000n });
  const result = run({
    invoices: [target],
    transfers: [payment],
    valuations: new Map([[payment.ingestKey, valued(125_075n)]]),
  });

  const decision = result.decisions[0]!;
  assert.equal(decision.outcome, "applied_paid");
  assert.deepEqual(decision.reasonCodes, ["reference_match", "exact_match", "settled"]);
  assert.equal(decision.allocation?.amountCents, 125_075n);
  assert.equal(decision.humanApprovalRequired, false);
  assert.equal(result.invoiceStates[0]?.status, "paid");
});

test("partial payment then completion", () => {
  const target = invoice({ id: "b", amountDueCents: 30_000n, reference: "ref-b" });
  const first = fact({ referenceCandidates: ["ref-b"], blockTime: 1_796_760_100 });
  const second = fact({ referenceCandidates: ["ref-b"], blockTime: 1_796_760_200 });
  const result = run({
    invoices: [target],
    transfers: [first, second],
    valuations: new Map([
      [first.ingestKey, valued(10_000n)],
      [second.ingestKey, valued(20_000n)],
    ]),
  });

  assert.equal(result.decisions[0]?.outcome, "applied_partial");
  assert.equal(result.decisions[0]?.remainingCents, 20_000n);
  assert.equal(result.decisions[1]?.outcome, "applied_paid");
  assert.equal(result.invoiceStates[0]?.paidCents, 30_000n);
  assert.equal(result.invoiceStates[0]?.status, "paid");
});

test("overpayment settles the invoice and escalates only the surplus", () => {
  const target = invoice({ id: "c", amountDueCents: 30_000n, reference: "ref-c" });
  const payment = fact({ referenceCandidates: ["ref-c"] });
  const result = run({
    invoices: [target],
    transfers: [payment],
    valuations: new Map([[payment.ingestKey, valued(32_500n)]]),
  });

  const decision = result.decisions[0]!;
  assert.equal(decision.outcome, "applied_overpaid");
  assert.equal(decision.allocation?.amountCents, 30_000n);
  assert.equal(decision.excessCents, 2_500n);
  assert.equal(decision.humanApprovalRequired, true);
  assert.equal(result.invoiceStates[0]?.status, "paid");
});

test("re-ingesting a known transfer changes nothing", () => {
  const target = invoice({ id: "d", amountDueCents: 30_000n, reference: "ref-d" });
  const payment = fact({ referenceCandidates: ["ref-d"] });
  const result = run({
    invoices: [target],
    transfers: [payment],
    valuations: new Map([[payment.ingestKey, valued(30_000n)]]),
    alreadyIngested: [payment.ingestKey],
  });

  assert.equal(result.decisions[0]?.outcome, "duplicate_ignored");
  assert.deepEqual(result.decisions[0]?.reasonCodes, ["duplicate_ingest"]);
  assert.equal(result.invoiceStates[0]?.paidCents, 0n);
  assert.equal(result.invoiceStates[0]?.status, "open");
});

test("the same transfer twice in one batch is applied only once", () => {
  const target = invoice({ id: "e", amountDueCents: 30_000n, reference: "ref-e" });
  const payment = fact({ ingestKey: "devnet:dupe:transfer:0", referenceCandidates: ["ref-e"] });
  const result = run({
    invoices: [target],
    transfers: [payment, payment],
    valuations: new Map([[payment.ingestKey, valued(30_000n)]]),
  });

  assert.equal(result.decisions.filter((d) => d.outcome === "applied_paid").length, 1);
  assert.equal(result.decisions.filter((d) => d.outcome === "duplicate_ignored").length, 1);
  assert.equal(result.invoiceStates[0]?.paidCents, 30_000n);
});

test("unreferenced payment is recorded but never auto-allocated", () => {
  const candidateA = invoice({ id: "f1", amountDueCents: 30_000n, reference: "ref-f1" });
  const candidateB = invoice({ id: "f2", amountDueCents: 29_950n, reference: "ref-f2" });
  const payment = fact({ referenceCandidates: [] });
  const result = run({
    invoices: [candidateA, candidateB],
    transfers: [payment],
    valuations: new Map([[payment.ingestKey, valued(30_000n)]]),
  });

  const decision = result.decisions[0]!;
  assert.equal(decision.outcome, "unidentified_payment");
  assert.deepEqual(decision.reasonCodes, ["reference_missing"]);
  assert.equal(decision.allocation, null);
  assert.equal(decision.excessCents, 30_000n);
  assert.equal(decision.humanApprovalRequired, true);
  assert.deepEqual(
    decision.candidateInvoices.map((candidate) => candidate.invoiceNumber).sort(),
    ["INV-f1", "INV-f2"],
  );
  assert.equal(
    result.invoiceStates.every((state) => state.paidCents === 0n),
    true,
  );
});

test("an unsupported mint never moves an invoice balance", () => {
  const target = invoice({ id: "g", amountDueCents: 30_000n, reference: "ref-g" });
  const payment = fact({ referenceCandidates: ["ref-g"] });
  const result = run({
    invoices: [target],
    transfers: [payment],
    valuations: new Map([[payment.ingestKey, unpriced("unsupported_mint")]]),
  });

  assert.equal(result.decisions[0]?.outcome, "rejected_unsupported_mint");
  assert.equal(result.decisions[0]?.allocation, null);
  assert.equal(result.invoiceStates[0]?.paidCents, 0n);
});

test("a second payment to a settled invoice is escalated, not double-counted", () => {
  const target = invoice({ id: "h", amountDueCents: 30_000n, reference: "ref-h" });
  const first = fact({ ingestKey: "devnet:first:transfer:0", referenceCandidates: ["ref-h"] });
  const settleRun = run({
    invoices: [target],
    transfers: [first],
    valuations: new Map([[first.ingestKey, valued(30_000n)]]),
    openingPaidCents: new Map(),
  });
  assert.equal(settleRun.decisions[0]?.outcome, "applied_paid");

  const second = fact({ ingestKey: "devnet:second:transfer:0", referenceCandidates: ["ref-h"] });
  const settledRun = reconcile({
    runId: "second",
    createdAt: "2026-12-08T20:05:00.000Z",
    policy: policy(),
    invoices: [target],
    transfers: [second],
    valuations: new Map([[second.ingestKey, valued(30_000n)]]),
    alreadyIngested: [first.ingestKey],
    openingPaidCents: new Map([[target.id, 30_000n]]),
  });

  assert.equal(settledRun.decisions[0]?.outcome, "unidentified_payment");
  assert.deepEqual(settledRun.decisions[0]?.reasonCodes, ["reference_already_settled"]);
  assert.equal(settledRun.decisions[0]?.excessCents, 30_000n);
  assert.equal(settledRun.invoiceStates[0]?.paidCents, 30_000n);
});

test("reconciliation is deterministic regardless of input order", () => {
  const target = invoice({ id: "i", amountDueCents: 30_000n, reference: "ref-i" });
  const other = invoice({ id: "j", amountDueCents: 12_345n, reference: "ref-j" });
  const p1 = fact({ ingestKey: "k1", referenceCandidates: ["ref-i"], blockTime: 1_796_760_100 });
  const p2 = fact({ ingestKey: "k2", referenceCandidates: ["ref-j"], blockTime: 1_796_760_200 });
  const p3 = fact({ ingestKey: "k3", referenceCandidates: [], blockTime: 1_796_760_300 });
  const valuations = new Map<string, Valuation>([
    ["k1", valued(10_000n)],
    ["k2", valued(12_345n)],
    ["k3", valued(5_000n)],
  ]);

  const forward = run({ invoices: [target, other], transfers: [p1, p2, p3], valuations });
  const reverse = run({ invoices: [other, target], transfers: [p3, p2, p1], valuations });

  const normalise = (value: unknown) =>
    JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? item.toString() : item));
  assert.equal(normalise(forward), normalise(reverse));
});

