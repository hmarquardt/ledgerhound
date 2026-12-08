/**
 * Schema, atomicity and idempotency tests against real SQLite.
 * These exercise the same SQL the Worker runs on D1.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { freshDatabase } from "./helpers/sqlite-d1.ts";
import { acquireIngestLock, assertLease, insertInvoice, LeaseLost, recordValuation, recordVerifiedTransfers, releaseIngestLock, upsertMerchant, applyReconciliation, advanceCursor } from "../src/db/store.ts";
import { conservation, getInvoice, listPayments, getPayment } from "../src/db/queries.ts";
import { buildPolicy } from "../tools/phase0/scenario.ts";
import type { TransferFact, Valuation } from "../src/core/types.ts";

const MERCHANT_ID = "merchant-test";
const WALLET = "2M7jpeCj4jhuZBfoycTy1zda5BAKK463KSApGYbJpY3t";
const MINT = "21iBJv1vsZc2DNFZ8PWZf5NLzND9CGAmQX9ZDXZGw2Lj";
const NOW = "2026-12-09T10:00:00.000Z";

const policy = buildPolicy({
  testUsdcMint: MINT,
  testUsdcDecimals: 6,
  unsupportedMint: "3v2GntHW7tFjHFhJrL2V4dExMoyyAK7wrbVpNdj3fb4B",
  unsupportedDecimals: 9,
});

async function seedMerchant(db: ReturnType<typeof freshDatabase>): Promise<void> {
  await upsertMerchant(db, {
    id: MERCHANT_ID,
    displayName: "Elastic Banana Studio",
    walletAddress: WALLET,
    network: "devnet",
    policy,
    now: NOW,
  });
}

function fact(overrides: Partial<TransferFact> = {}): TransferFact {
  return {
    ingestKey: overrides.ingestKey ?? "devnet:sigA:transfer:0",
    transferIndex: overrides.transferIndex ?? 0,
    network: "devnet",
    signature: overrides.signature ?? "sigA",
    slot: overrides.slot ?? 100,
    blockTime: overrides.blockTime ?? 1_796_800_000,
    confirmationStatus: "finalized",
    feePayer: "payer",
    fromAccount: "fromAta",
    fromOwner: "customerA",
    toAccount: "toAta",
    toOwner: WALLET,
    mint: overrides.mint ?? { kind: "spl", address: MINT, decimals: 6, symbol: null },
    amountMinor: overrides.amountMinor ?? 100_000_000n,
    decimals: 6,
    referenceCandidates: overrides.referenceCandidates ?? [],
    memo: overrides.memo ?? null,
    evidence: { instructionIndex: 0, instructionType: "spl-token.transferChecked", program: "spl-token", tokenAccountIndex: 2 },
  };
}

function valuation(cents: bigint): Valuation {
  return {
    status: "valued",
    valueUsdMicros: cents * 10_000n,
    valueCents: cents,
    price: {
      source: "issuer_peg",
      sourceRef: "test",
      priceUsdMicros: 1_000_000n,
      asOfUnix: 1_796_800_000,
      retrievedAtUnix: 1_796_800_010,
      skewSeconds: 0,
    },
    reasonCode: "price_ok",
    detail: "test",
  };
}

async function seedInvoice(db: ReturnType<typeof freshDatabase>, due: bigint, tolerance = 0n): Promise<string> {
  const id = `inv-${due}-${tolerance}`;
  await insertInvoice(db, {
    id,
    merchantId: MERCHANT_ID,
    customerId: null,
    invoiceNumber: `INV-${id}`,
    amountDueCents: due,
    reference: `ref-${id}`,
    acceptedMints: [`spl:${MINT}`],
    memoLabel: "test",
    settlementToleranceCents: tolerance,
    issuedAt: NOW,
    dueAt: null,
    now: NOW,
  });
  return id;
}

test("migrations apply cleanly and enforce the core uniqueness rules", async () => {
  const db = freshDatabase();
  await seedMerchant(db);
  const tables = db.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[];
  const names = tables.map((t) => t.name);
  for (const expected of ["merchants", "invoices", "payments", "payment_evidence", "valuations", "allocations", "exceptions", "journal", "cursors", "ingest_runs", "agent_tool_calls"]) {
    assert.ok(names.includes(expected), `missing table ${expected}`);
  }
  await seedInvoice(db, 500n);
  await assert.rejects(
    async () => {
      await insertInvoice(db, {
        id: "dup", merchantId: MERCHANT_ID, customerId: null, invoiceNumber: "INV-dup",
        amountDueCents: 1n, reference: `ref-inv-500-0`, acceptedMints: [`spl:${MINT}`],
        memoLabel: "dup", settlementToleranceCents: 0n, issuedAt: NOW, dueAt: null, now: NOW,
      });
    },
    /UNIQUE|constraint/i,
    "a duplicate payment reference must be rejected by the database",
  );
});

test("ingestion is idempotent: re-recording the same transfer changes nothing", async () => {
  const db = freshDatabase();
  await seedMerchant(db);
  const transfer = fact();
  const input = {
    merchantId: MERCHANT_ID, network: "devnet", signature: "sigA", slot: 100, blockTime: 1_796_800_000,
    confirmationStatus: "finalized", evidenceId: "ev:devnet:sigA", payloadJson: "{\"ok\":true}",
    payloadSha256: "deadbeef", rpcEndpoint: "https://api.devnet.solana.com", transfers: [transfer], now: NOW,
  };
  await recordVerifiedTransfers(db, input);
  await recordVerifiedTransfers(db, input);
  await recordVerifiedTransfers(db, input);

  const rows = await listPayments(db, MERCHANT_ID);
  assert.equal(rows.length, 1, "exactly one payment row");
  const evidence = db.db.prepare("SELECT COUNT(*) AS c FROM payment_evidence").get() as { c: number };
  assert.equal(evidence.c, 1, "evidence is written once");
  const journal = db.db.prepare("SELECT COUNT(*) AS c FROM journal WHERE action='payment.observed'").get() as { c: number };
  assert.equal(journal.c, 1, "journal entries are deduplicated by id");
});

test("a failing statement rolls the whole batch back", async () => {
  const db = freshDatabase();
  await seedMerchant(db);
  const before = db.db.prepare("SELECT COUNT(*) AS c FROM payments").get() as { c: number };

  await assert.rejects(async () => {
    await db.batch([
      db.prepare("INSERT INTO payments (id) VALUES ('partial')"),
      db.prepare("INSERT INTO definitely_not_a_table (x) VALUES (1)"),
    ]);
  });

  const after = db.db.prepare("SELECT COUNT(*) AS c FROM payments").get() as { c: number };
  assert.equal(before.c, after.c, "no partial writes survive a failed batch");
});

test("allocations never exceed the invoice, whatever order payments arrive in", async () => {
  const db = freshDatabase();
  await seedMerchant(db);
  const invoiceId = await seedInvoice(db, 500n);

  for (const [signature, cents] of [
    ["sigP1", 300n],
    ["sigP2", 300n],
  ] as const) {
    await recordVerifiedTransfers(db, {
      merchantId: MERCHANT_ID, network: "devnet", signature, slot: 1, blockTime: 1_796_800_000,
      confirmationStatus: "finalized", evidenceId: `ev:${signature}`, payloadJson: "{}", payloadSha256: "x",
      rpcEndpoint: "rpc", transfers: [fact({ signature, ingestKey: `devnet:${signature}:transfer:0`, amountMinor: cents * 10_000n })], now: NOW,
    });
    const payment = (await listPayments(db, MERCHANT_ID)).find((p) => p.signature === signature)!;
    await recordValuation(db, { paymentId: payment.id, merchantId: MERCHANT_ID, attempt: 1, valuation: valuation(cents), now: NOW });
  }

  // Apply both, in reverse order, to prove the clamp is order-independent.
  const payments = await listPayments(db, MERCHANT_ID);
  for (const payment of payments) {
    await applyReconciliation(db, {
      paymentId: payment.id, merchantId: MERCHANT_ID, invoiceId, amountCents: BigInt(payment.value_cents!),
      toleranceAppliedCents: 0n, valueCents: BigInt(payment.value_cents!), reason: "reference",
      outcome: "applied_partial", reasonCodes: ["reference_match"], candidates: [], exceptionKind: null, matchedReference: null, lease: null,
      journalDetail: { test: true }, now: NOW,
    });
  }

  const invoice = await getInvoice(db, invoiceId);
  assert.equal(invoice?.paid_cents, 500, "paid amount is clamped to the amount due");
  assert.equal(invoice?.status, "paid");
  const stats = await conservation(db, MERCHANT_ID);
  assert.equal(stats.allocatedCents, 500, "only the outstanding balance is allocated");
  assert.equal(stats.valuedCents, 600);
  assert.equal(stats.excessCents, 100, "the surplus stays visible, not absorbed");
  assert.equal(stats.overAllocatedInvoices, 0);
  assert.equal(stats.conservationOk, true);
});

test("SQL invoice status matches engine tolerance semantics", async () => {
  const db = freshDatabase();
  await seedMerchant(db);
  const invoiceId = await seedInvoice(db, 500n, 2n);
  await recordVerifiedTransfers(db, {
    merchantId: MERCHANT_ID, network: "devnet", signature: "sigT", slot: 1, blockTime: 1_796_800_000,
    confirmationStatus: "finalized", evidenceId: "ev:sigT", payloadJson: "{}", payloadSha256: "x", rpcEndpoint: "rpc",
    transfers: [fact({ signature: "sigT", ingestKey: "devnet:sigT:transfer:0" })], now: NOW,
  });
  const payment = (await listPayments(db, MERCHANT_ID))[0]!;
  await recordValuation(db, { paymentId: payment.id, merchantId: MERCHANT_ID, attempt: 1, valuation: valuation(499n), now: NOW });
  await applyReconciliation(db, {
    paymentId: payment.id, merchantId: MERCHANT_ID, invoiceId, amountCents: 499n, toleranceAppliedCents: 1n,
    valueCents: 499n, reason: "reference", outcome: "applied_paid", reasonCodes: ["reference_match", "settled_within_tolerance"],
    candidates: [], exceptionKind: null, matchedReference: null, lease: null, journalDetail: {}, now: NOW,
  });

  const invoice = await getInvoice(db, invoiceId);
  assert.equal(invoice?.paid_cents, 499, "amount received is unchanged");
  assert.equal(invoice?.tolerance_applied_cents, 1, "tolerance is disclosed separately");
  assert.equal(invoice?.status, "paid");
  assert.notEqual(invoice?.settled_at, null);

  const stored = await getPayment(db, payment.id);
  assert.equal(stored?.value_cents, 499);
});

test("the ingest lock prevents overlapping pipeline runs and fences stale holders", async () => {
  const db = freshDatabase();
  const first = await acquireIngestLock(db, "run-a", 1_000, 120);
  assert.deepEqual(first, { acquired: true, generation: 1 });
  const second = await acquireIngestLock(db, "run-b", 1_001, 120);
  assert.equal(second.acquired, false, "a second holder cannot start while the lease is live");
  const afterExpiry = await acquireIngestLock(db, "run-c", 1_200, 120);
  assert.equal(afterExpiry.acquired, true, "an expired lease can be taken over");
  assert.equal(afterExpiry.generation, 2, "every takeover increments the fencing token");

  // The superseded holder can prove it lost the lease, and its release cannot clear
  // the new holder's lease.
  await assert.rejects(assertLease(db, "run-a", 1), LeaseLost);
  await assertLease(db, "run-c", 2);
  await releaseIngestLock(db, "run-a", 1);
  await assertLease(db, "run-c", 2);
});

test("a stale pipeline lease cannot commit an allocation after takeover", async () => {
  const db = freshDatabase();
  await seedMerchant(db);
  const invoiceId = await seedInvoice(db, 20000n);
  const signature = "sigFence";
  await recordVerifiedTransfers(db, {
    merchantId: MERCHANT_ID, network: "devnet", signature, slot: 120, blockTime: 1_796_800_500,
    confirmationStatus: "finalized", evidenceId: `ev:${signature}`, payloadJson: "{}", payloadSha256: "sha",
    rpcEndpoint: "scripted", transfers: [fact({ signature, ingestKey: `devnet:${signature}:transfer:0`, slot: 120, amountMinor: 200_000_000n })],
    now: NOW,
  });
  const payment = (await listPayments(db, MERCHANT_ID)).find((p) => p.signature === signature)!;
  await recordValuation(db, { paymentId: payment.id, merchantId: MERCHANT_ID, attempt: 1, valuation: valuation(20000n), now: NOW });

  const first = await acquireIngestLock(db, "run-a", 1_000, 120);
  const second = await acquireIngestLock(db, "run-b", 1_200, 120);
  assert.equal(first.acquired, true);
  assert.equal(second.acquired, true, "the expired lease was taken over");

  const write = {
    paymentId: payment.id,
    merchantId: MERCHANT_ID,
    invoiceId,
    amountCents: 20000n,
    toleranceAppliedCents: 0n,
    valueCents: 20000n,
    reason: "reference" as const,
    outcome: "applied_paid",
    reasonCodes: ["reference_match", "exact_match", "settled"],
    candidates: [],
    exceptionKind: null,
    matchedReference: null,
    journalDetail: { test: "fencing" },
    now: NOW,
  };

  // The stale worker writes with its old generation: nothing may apply.
  const stale = await applyReconciliation(db, { ...write, lease: { holder: "run-a", generation: 1 } });
  assert.equal(stale.allocated, false);
  const staleInvoice = await getInvoice(db, invoiceId);
  assert.equal(staleInvoice?.paid_cents, 0, "a superseded worker cannot move an invoice");
  assert.equal(staleInvoice?.status, "open");

  // The current holder can.
  const current = await applyReconciliation(db, { ...write, lease: { holder: "run-b", generation: 2 } });
  assert.equal(current.allocated, true);
  const invoice = await getInvoice(db, invoiceId);
  assert.equal(invoice?.paid_cents, 20000);
  assert.equal(invoice?.status, "paid");
});

test("cursors are keyed per address and type", async () => {
  const db = freshDatabase();
  await advanceCursor(db, { network: "devnet", address: WALLET, cursorType: "wallet", lastSignature: "s1", lastSlot: 10, now: NOW });
  await advanceCursor(db, { network: "devnet", address: WALLET, cursorType: "wallet", lastSignature: "s2", lastSlot: 9, now: NOW });
  const row = db.db.prepare("SELECT COUNT(*) AS c FROM cursors").get() as { c: number };
  assert.equal(row.c, 1, "one row per (network, address, type)");
  const cursor = db.db.prepare("SELECT last_signature FROM cursors").get() as { last_signature: string };
  assert.equal(cursor.last_signature, "s2");
});
