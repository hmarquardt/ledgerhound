/**
 * Deterministic action enforcement.
 *
 * These tests attack the gate directly: they hand it proposals a model could plausibly
 * produce (an invented amount, a settled invoice, a payment that is already allocated, a
 * proposal made against stale state) and assert that every one is refused, and that the
 * approval workflow cannot be used to launder a refusal into a ledger entry.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { MERCHANT_ID, NOW, policy, seedCase } from "./helpers/investigation-fixture.ts";
import { AUTO_PERMITTED_ACTIONS, LEDGER_WRITING_ACTIONS, engineAllocation, evaluateProposal } from "../src/agent/investigation/policyGate.ts";
import { decideProposal } from "../src/agent/investigation/approval.ts";
import { reconcile } from "../src/core/reconcile.ts";
import { getInvoice, listAllocationForPayment } from "../src/db/queries.ts";
import type { InvoiceRow, PaymentRow } from "../src/db/rows.ts";

async function loadPayment(db: Awaited<ReturnType<typeof seedCase>>["db"], paymentId: string): Promise<PaymentRow> {
  return db.db.prepare(`SELECT * FROM payments WHERE id = ?`).get(paymentId) as unknown as PaymentRow;
}

async function loadInvoice(db: Awaited<ReturnType<typeof seedCase>>["db"], invoiceId: string): Promise<InvoiceRow> {
  return (await getInvoice(db, invoiceId)) as InvoiceRow;
}

const baseIntent = {
  kind: "allocate",
  invoiceId: null as string | null,
  amountCents: 30000n,
  evidenceRefs: ["payment:PAY", "invoice:INV"],
  policyId: policy.policyId,
};

test("only escalate and no_action may conclude without a human; allocate never can", () => {
  assert.deepEqual([...AUTO_PERMITTED_ACTIONS].sort(), ["escalate", "no_action"]);
  assert.deepEqual([...LEDGER_WRITING_ACTIONS], ["allocate"]);
  for (const action of LEDGER_WRITING_ACTIONS) {
    assert.equal((AUTO_PERMITTED_ACTIONS as readonly string[]).includes(action), false);
  }
});

test("the gate's arithmetic matches the reconciliation engine exactly", () => {
  const cases = [
    { value: 30000n, due: 30000n, paid: 0n, tolerance: 2n },
    { value: 499n, due: 500n, paid: 0n, tolerance: 0n },
    { value: 499n, due: 500n, paid: 0n, tolerance: 2n },
    { value: 90000n, due: 50000n, paid: 0n, tolerance: 0n },
    { value: 1000n, due: 50000n, paid: 49000n, tolerance: 0n },
    { value: 500n, due: 1000n, paid: 700n, tolerance: 2n },
  ];
  for (const entry of cases) {
    const computed = engineAllocation({
      valueCents: entry.value,
      invoiceAmountDueCents: entry.due,
      invoicePaidCents: entry.paid,
      settlementToleranceCents: entry.tolerance,
    });
    const run = reconcile({
      runId: "parity",
      createdAt: NOW,
      policy,
      invoices: [
        {
          id: "inv",
          invoiceNumber: "INV",
          merchantId: MERCHANT_ID,
          currency: "USD" as const,
          amountDueCents: entry.due,
          reference: "ref",
          acceptedMints: ["spl:21iBJv1vsZc2DNFZ8PWZf5NLzND9CGAmQX9ZDXZGw2Lj"],
          status: "open" as const,
          issuedAt: NOW,
          dueAt: null,
          memoLabel: "test",
          settlementToleranceCents: entry.tolerance,
        },
      ],
      transfers: [
        {
          ingestKey: "k",
          transferIndex: 0,
          network: "devnet",
          signature: "sig",
          slot: 1,
          blockTime: 1_796_800_000,
          confirmationStatus: "finalized",
          feePayer: "p",
          fromAccount: "a",
          fromOwner: "o",
          toAccount: "b",
          toOwner: "o2",
          mint: { kind: "spl", address: "21iBJv1vsZc2DNFZ8PWZf5NLzND9CGAmQX9ZDXZGw2Lj", decimals: 6, symbol: null },
          amountMinor: entry.value * 10n ** 6n,
          decimals: 6,
          referenceCandidates: ["ref"],
          memo: null,
          evidence: { instructionIndex: 0, instructionType: "transfer", program: "spl-token", tokenAccountIndex: 2 },
        },
      ],
      valuations: new Map([
        [
          "k",
          {
            status: "valued" as const,
            valueUsdMicros: entry.value * 10_000n,
            valueCents: entry.value,
            price: {
              source: "issuer_peg" as const,
              sourceRef: "test",
              priceUsdMicros: 1_000_000n,
              asOfUnix: 1_796_800_000,
              retrievedAtUnix: 1_796_800_000,
              skewSeconds: 0,
            },
            reasonCode: "price_ok" as const,
            detail: "test",
          },
        ],
      ]),
      alreadyIngested: [],
      openingPaidCents: new Map([["inv", entry.paid]]),
    });
    const decision = run.decisions[0]!;
    assert.equal(computed.creditCents, decision.allocation?.amountCents ?? 0n, `credit parity for ${entry.value}/${entry.due}/${entry.paid}/${entry.tolerance}`);
    assert.equal(computed.toleranceAppliedCents, decision.toleranceAppliedCents, `tolerance parity for ${entry.value}/${entry.due}/${entry.paid}/${entry.tolerance}`);
    // Settling and being paid are the same thing; an overpayment also settles the invoice.
    assert.equal(
      computed.settles,
      decision.outcome === "applied_paid" || decision.outcome === "applied_overpaid",
      `settlement parity for ${entry.value}/${entry.due}/${entry.paid}/${entry.tolerance}`,
    );
  }
});

test("the gate refuses a proposal the ledger does not support", async () => {
  const seed = await seedCase();
  const payment = await loadPayment(seed.db, seed.paymentId);
  const invoice = await loadInvoice(seed.db, seed.invoiceId!);
  const intent = { ...baseIntent, paymentId: seed.paymentId, invoiceId: invoice.id, evidenceRefs: [`payment:${seed.paymentId}`] };

  const ok = evaluateProposal({
    policy,
    merchantId: MERCHANT_ID,
    intent,
    payment,
    invoice,
    existingAllocation: null,
  });
  assert.equal(ok.permitted, true);
  assert.equal(ok.requiresHumanApproval, true, "an allocation always needs a human");
  assert.equal(ok.autoApply, false);
  assert.equal(ok.creditCents, 30000n);

  const cases: Array<[string, Parameters<typeof evaluateProposal>[0], string]> = [
    [
      "invented amount",
      { policy, merchantId: MERCHANT_ID, intent: { ...intent, amountCents: 99999n }, payment, invoice, existingAllocation: null },
      "amount_mismatch",
    ],
    [
      "already allocated",
      { policy, merchantId: MERCHANT_ID, intent, payment, invoice, existingAllocation: { invoiceId: invoice.id, amountCents: 30000 } },
      "payment_already_allocated",
    ],
    [
      "missing evidence",
      { policy, merchantId: MERCHANT_ID, intent: { ...intent, evidenceRefs: [] }, payment, invoice, existingAllocation: null },
      "missing_evidence",
    ],
    [
      "wrong policy",
      { policy, merchantId: MERCHANT_ID, intent: { ...intent, policyId: "other" }, payment, invoice, existingAllocation: null },
      "policy_mismatch",
    ],
    [
      "unknown action",
      { policy, merchantId: MERCHANT_ID, intent: { ...intent, kind: "write_journal" }, payment, invoice, existingAllocation: null },
      "unknown_action",
    ],
    [
      "stale basis",
      {
        policy,
        merchantId: MERCHANT_ID,
        intent,
        payment,
        invoice,
        existingAllocation: null,
        basis: { paymentValueCents: 30000, invoicePaidCents: 500 },
      },
      "stale_proposal",
    ],
    [
      "unvalued payment",
      { policy, merchantId: MERCHANT_ID, intent, payment: { ...payment, value_cents: null }, invoice, existingAllocation: null },
      "payment_unvalued",
    ],
    [
      "settled invoice",
      { policy, merchantId: MERCHANT_ID, intent, payment, invoice: { ...invoice, status: "paid" }, existingAllocation: null },
      "invoice_not_open",
    ],
    [
      "asset the invoice does not accept",
      { policy, merchantId: MERCHANT_ID, intent, payment: { ...payment, mint: "spl:someOtherToken" }, invoice, existingAllocation: null },
      "invoice_asset_mismatch",
    ],
  ];

  for (const [label, input, reason] of cases) {
    const result = evaluateProposal(input);
    assert.equal(result.permitted, false, `${label} must be refused`);
    assert.ok(result.reasons.includes(reason as never), `${label} should report ${reason}, got ${result.reasons.join(",")}`);
  }
});

async function seedApprovalCase(options: { kind?: string; amountCents?: bigint; invoiceId?: string } = {}) {
  const seed = await seedCase();
  const investigationId = `inv:${seed.paymentId}`;
  const proposalId = `prop:${investigationId}`;
  const invoiceId = options.invoiceId ?? seed.invoiceId!;

  seed.db.db
    .prepare(
      `INSERT INTO investigations (id, merchant_id, exception_id, payment_id, trigger, state, attempts, fingerprint,
         turns_used, tool_calls_used, price_calls_used, cost_micros, disposition, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'exception_new', 'awaiting_approval', 1, 'fp', 2, 2, 0, 900, 'awaiting_approval', ?, ?)`,
    )
    .run(investigationId, MERCHANT_ID, seed.exceptionId, seed.paymentId, NOW, NOW);

  const invoice = await loadInvoice(seed.db, invoiceId);
  seed.db.db
    .prepare(
      `INSERT INTO proposals (id, investigation_id, merchant_id, payment_id, invoice_id, kind, amount_cents, tolerance_cents,
         policy_id, state, gate_json, basis_json, rationale, evidence_refs_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 'awaiting_approval', '{}', ?, 'test proposal', ?, ?)`,
    )
    .run(
      proposalId,
      investigationId,
      MERCHANT_ID,
      seed.paymentId,
      invoiceId,
      options.kind ?? "allocate",
      Number(options.amountCents ?? 30000n),
      policy.policyId,
      JSON.stringify({ paymentValueCents: 30000, invoicePaidCents: invoice.paid_cents, policyId: policy.policyId }),
      JSON.stringify([`payment:${seed.paymentId}`]),
      NOW,
    );

  return { ...seed, investigationId, proposalId, invoiceId };
}

test("a rejection is recorded immutably and writes no accounting entry", async () => {
  const seed = await seedApprovalCase();
  const result = await decideProposal({
    db: seed.db,
    merchantId: MERCHANT_ID,
    proposalId: seed.proposalId,
    decision: "rejected",
    decidedBy: "operator:hank",
    note: "That invoice was paid by bank transfer; this payment is something else.",
    policy,
    now: NOW,
  });

  assert.equal(result.ok, true);
  assert.equal(result.applied, true);
  assert.equal(await listAllocationForPayment(seed.db, seed.paymentId), null, "no allocation");
  const invoice = await getInvoice(seed.db, seed.invoiceId);
  assert.equal(invoice?.paid_cents, 0, "no balance change");

  const decision = seed.db.db
    .prepare(`SELECT decision, decided_by, note, allocation_id FROM proposal_decisions WHERE proposal_id = ?`)
    .get(seed.proposalId) as { decision: string; decided_by: string; note: string; allocation_id: string | null };
  assert.equal(decision.decision, "rejected");
  assert.equal(decision.decided_by, "operator:hank");
  assert.equal(decision.allocation_id, null);
  assert.match(decision.note, /bank transfer/);

  const investigation = seed.db.db.prepare(`SELECT state, disposition FROM investigations WHERE id = ?`).get(seed.investigationId) as {
    state: string;
    disposition: string;
  };
  assert.equal(investigation.state, "resolved");
  assert.equal(investigation.disposition, "rejected_by_operator");

  // A second decision on the same proposal does nothing.
  const again = await decideProposal({
    db: seed.db,
    merchantId: MERCHANT_ID,
    proposalId: seed.proposalId,
    decision: "approved",
    decidedBy: "operator:hank",
    note: null,
    policy,
    now: NOW,
  });
  assert.equal(again.applied, false);
  assert.equal(again.reason, "already_decided");
});

test("an approval that no longer matches the ledger is refused rather than applied", async () => {
  const seed = await seedApprovalCase();
  // The world moves: another payment settles the invoice first.
  seed.db.db.prepare(`UPDATE invoices SET paid_cents = amount_due_cents, status = 'paid' WHERE id = ?`).run(seed.invoiceId);

  const result = await decideProposal({
    db: seed.db,
    merchantId: MERCHANT_ID,
    proposalId: seed.proposalId,
    decision: "approved",
    decidedBy: "operator:hank",
    note: null,
    policy,
    now: NOW,
  });
  assert.equal(result.applied, false);
  assert.match(result.reason, /gate_refused/);
  assert.ok(result.gateReasons.includes("invoice_not_open"));
  assert.equal(await listAllocationForPayment(seed.db, seed.paymentId), null);

  const proposal = seed.db.db.prepare(`SELECT state FROM proposals WHERE id = ?`).get(seed.proposalId) as { state: string };
  assert.equal(proposal.state, "refused_by_policy");
  const decision = seed.db.db.prepare(`SELECT decision FROM proposal_decisions WHERE proposal_id = ?`).get(seed.proposalId) as {
    decision: string;
  };
  assert.equal(decision.decision, "refused_by_policy", "the refusal itself is audited");
});

test("an approval records the operator, the policy, the allocation and the journal entry", async () => {
  const seed = await seedApprovalCase();
  const result = await decideProposal({
    db: seed.db,
    merchantId: MERCHANT_ID,
    proposalId: seed.proposalId,
    decision: "approved",
    decidedBy: "operator:hank",
    note: "Customer confirmed by email.",
    policy,
    now: NOW,
  });
  assert.equal(result.applied, true, result.reason);

  const invoice = await getInvoice(seed.db, seed.invoiceId);
  assert.equal(invoice?.paid_cents, 30000);
  assert.equal(invoice?.status, "paid");

  const allocation = await listAllocationForPayment(seed.db, seed.paymentId);
  assert.equal(allocation?.invoice_id, seed.invoiceId);
  assert.equal(allocation?.amount_cents, 30000);

  const proposal = seed.db.db
    .prepare(`SELECT state, decided_by, applied_allocation_id FROM proposals WHERE id = ?`)
    .get(seed.proposalId) as { state: string; decided_by: string; applied_allocation_id: string };
  assert.equal(proposal.state, "approved");
  assert.equal(proposal.decided_by, "operator:hank");
  assert.equal(proposal.applied_allocation_id, `alloc:${seed.paymentId}`);

  const journal = seed.db.db
    .prepare(`SELECT id, action FROM journal WHERE entity_id = ? ORDER BY seq`)
    .all(seed.paymentId) as Array<{ id: string; action: string }>;
  assert.ok(journal.some((row) => row.action === "payment.human_approved_allocation"));

  // The exception this case came from is closed by the approval, not before it.
  const exception = seed.db.db.prepare(`SELECT status FROM exceptions WHERE id = ?`).get(seed.exceptionId) as { status: string };
  assert.equal(exception.status, "resolved");

  // The investigation is resolved and points at the same evidence.
  const investigation = seed.db.db.prepare(`SELECT state, disposition FROM investigations WHERE id = ?`).get(seed.investigationId) as {
    state: string;
    disposition: string;
  };
  assert.equal(investigation.state, "resolved");
  assert.equal(investigation.disposition, "approved_by_operator");
});

test("a proposal for another merchant cannot be decided from this one", async () => {
  const seed = await seedApprovalCase();
  const result = await decideProposal({
    db: seed.db,
    merchantId: "merchant-somebody-else",
    proposalId: seed.proposalId,
    decision: "approved",
    decidedBy: "operator:hank",
    note: null,
    policy,
    now: NOW,
  });
  assert.equal(result.applied, false);
  assert.equal(result.reason, "merchant_mismatch");
  assert.equal(await listAllocationForPayment(seed.db, seed.paymentId), null);
});
