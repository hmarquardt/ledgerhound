/**
 * The operator approval workflow.
 *
 * This is the only place in LedgerHound where a model's recommendation can become an
 * accounting entry, and it takes a human identity to do it.
 *
 * Properties, all enforced by the SQL rather than by control flow:
 *
 *  - **Single-shot.** The proposal row only moves out of `awaiting_approval` once. A
 *    second approval finds `state = 'approved'`, updates nothing, and inserts nothing,
 *    because the allocation insert is joined to `proposals.state = 'approved'` *and*
 *    `allocations.payment_id` is UNIQUE.
 *  - **Atomic.** The decision, the allocation, the invoice roll-up, the journal and the
 *    timeline event are one transaction. There is no state in which money moved and the
 *    reason did not get recorded.
 *  - **Current-state re-checked.** The gate runs again against the ledger as it is now,
 *    not as it was when the agent proposed. A changed invoice or a payment that has
 *    since been allocated refuses the approval instead of applying a stale proposal.
 */

import type { D1Like } from "../../db/d1.ts";
import { batch, first, run } from "../../db/d1.ts";
import type { D1Statement } from "../../db/d1.ts";
import type { MerchantPolicy } from "../../core/policy.ts";
import type { InvoiceRow, PaymentRow } from "../../db/rows.ts";
import { getInvoice, listAllocationForPayment } from "../../db/queries.ts";
import type { ProposalRow } from "../../db/investigations.ts";
import { getProposal } from "../../db/investigations.ts";
import { evaluateProposal } from "./policyGate.ts";

export interface DecisionInput {
  readonly db: D1Like;
  readonly merchantId: string;
  readonly proposalId: string;
  readonly decision: "approved" | "rejected";
  /** Authenticated operator identity (never a model name). */
  readonly decidedBy: string;
  readonly note: string | null;
  readonly policy: MerchantPolicy;
  readonly now: string;
}

export interface DecisionResult {
  readonly ok: boolean;
  readonly applied: boolean;
  readonly state: string;
  readonly reason: string;
  readonly allocationId: string | null;
  readonly journalId: string | null;
  readonly gateReasons: readonly string[];
}

function allocationStatement(
  db: D1Like,
  input: {
    allocationId: string;
    proposalId: string;
    decidedBy: string;
    paymentId: string;
    invoiceId: string;
    reason: string;
    now: string;
  },
): D1Statement {
  // Capacity is still checked in SQL (MIN(value, outstanding)) and the insert is
  // additionally conditioned on the proposal having been approved by this operator in
  // this transaction, so an approval cannot produce a credit the engine would refuse.
  return db
    .prepare(
      `INSERT INTO allocations (id, payment_id, invoice_id, amount_cents, tolerance_applied_cents, reason, created_at)
       SELECT ?, p.id, i.id,
              MIN(p.value_cents, MAX(i.amount_due_cents - COALESCE((SELECT SUM(a.amount_cents) FROM allocations a WHERE a.invoice_id = i.id), 0), 0)),
              0, ?, ?
         FROM payments p
         JOIN invoices i ON i.id = ?
         JOIN proposals pr ON pr.id = ? AND pr.state = 'approved' AND pr.decided_by = ?
        WHERE p.id = ? AND p.value_cents IS NOT NULL AND i.status != 'void'
       ON CONFLICT(payment_id) DO NOTHING`,
    )
    .bind(
      input.allocationId,
      input.reason,
      input.now,
      input.invoiceId,
      input.proposalId,
      input.decidedBy,
      input.paymentId,
    );
}

function invoiceRollupStatement(db: D1Like, invoiceId: string, now: string): D1Statement {
  // Identical semantics to the deterministic stage's roll-up: paid_cents is the sum of
  // allocations; tolerance_applied_cents discloses (never invents) a shortfall.
  return db
    .prepare(
      `UPDATE invoices SET
         paid_cents = (SELECT COALESCE(SUM(amount_cents),0) FROM allocations WHERE invoice_id = invoices.id),
         tolerance_applied_cents = MAX(0, MIN(settlement_tolerance_cents,
           amount_due_cents - (SELECT COALESCE(SUM(amount_cents),0) FROM allocations WHERE invoice_id = invoices.id))),
         status = CASE
           WHEN (SELECT COALESCE(SUM(amount_cents),0) FROM allocations WHERE invoice_id = invoices.id) + settlement_tolerance_cents >= amount_due_cents THEN 'paid'
           WHEN (SELECT COALESCE(SUM(amount_cents),0) FROM allocations WHERE invoice_id = invoices.id) > 0 THEN 'partially_paid'
           ELSE 'open' END,
         settled_at = CASE
           WHEN settled_at IS NULL AND (
             (SELECT COALESCE(SUM(amount_cents),0) FROM allocations WHERE invoice_id = invoices.id) + settlement_tolerance_cents >= amount_due_cents
           ) THEN ? ELSE settled_at END
       WHERE id = ?`,
    )
    .bind(now, invoiceId);
}

function eventStatement(
  db: D1Like,
  input: { investigationId: string; id: string; at: string; type: string; summary: string; detail: Record<string, unknown> },
): D1Statement {
  return db
    .prepare(
      `INSERT INTO investigation_events (id, investigation_id, at, type, summary, detail_json)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    )
    .bind(input.id, input.investigationId, input.at, input.type, input.summary.slice(0, 400), JSON.stringify(input.detail));
}

function decisionStatement(
  db: D1Like,
  input: {
    proposalId: string;
    investigationId: string;
    decision: string;
    decidedBy: string;
    note: string | null;
    policyId: string;
    gateJson: string;
    allocationId: string | null;
    journalId: string | null;
    at: string;
  },
): D1Statement {
  return db
    .prepare(
      `INSERT INTO proposal_decisions (id, proposal_id, investigation_id, decision, decided_by, note, policy_id,
         gate_json, allocation_id, journal_id, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    )
    .bind(
      `pd:${input.proposalId}:${input.decision}`,
      input.proposalId,
      input.investigationId,
      input.decision,
      input.decidedBy,
      input.note,
      input.policyId,
      input.gateJson,
      input.allocationId,
      input.journalId,
      input.at,
    );
}

function journalStatement(
  db: D1Like,
  input: {
    id: string;
    merchantId: string;
    entityType: string;
    entityId: string;
    action: string;
    detail: Record<string, unknown>;
    at: string;
  },
): D1Statement {
  return db
    .prepare(
      `INSERT INTO journal (id, merchant_id, entity_type, entity_id, action, detail_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    )
    .bind(input.id, input.merchantId, input.entityType, input.entityId, input.action, JSON.stringify(input.detail), input.at);
}

function basisOf(proposal: ProposalRow): { paymentValueCents: number | null; invoicePaidCents: number | null } | null {
  try {
    const parsed = JSON.parse(proposal.basis_json) as { paymentValueCents?: number | null; invoicePaidCents?: number | null };
    return { paymentValueCents: parsed.paymentValueCents ?? null, invoicePaidCents: parsed.invoicePaidCents ?? null };
  } catch {
    return null;
  }
}

/**
 * Applies an operator decision. Returns `applied: false` with a machine-readable reason
 * when nothing changed (already decided, stale proposal, or the gate refused).
 */
export async function decideProposal(input: DecisionInput): Promise<DecisionResult> {
  const proposal = await getProposal(input.db, input.proposalId);
  if (!proposal) {
    return { ok: false, applied: false, state: "missing", reason: "proposal_not_found", allocationId: null, journalId: null, gateReasons: [] };
  }
  if (proposal.merchant_id !== input.merchantId) {
    return { ok: false, applied: false, state: proposal.state, reason: "merchant_mismatch", allocationId: null, journalId: null, gateReasons: [] };
  }
  if (proposal.state !== "awaiting_approval") {
    return {
      ok: false,
      applied: false,
      state: proposal.state,
      reason: "already_decided",
      allocationId: proposal.applied_allocation_id,
      journalId: null,
      gateReasons: [],
    };
  }
  if (!input.decidedBy || input.decidedBy.trim().length < 3) {
    return { ok: false, applied: false, state: proposal.state, reason: "operator_identity_required", allocationId: null, journalId: null, gateReasons: [] };
  }

  const payment = await first<PaymentRow>(input.db, `SELECT * FROM payments WHERE id = ?`, proposal.payment_id);
  const invoice: InvoiceRow | null = proposal.invoice_id ? await getInvoice(input.db, proposal.invoice_id) : null;
  const existingAllocation = await listAllocationForPayment(input.db, proposal.payment_id);
  const gate = evaluateProposal({
    policy: input.policy,
    merchantId: input.merchantId,
    intent: {
      kind: proposal.kind,
      paymentId: proposal.payment_id,
      invoiceId: proposal.invoice_id,
      amountCents: BigInt(proposal.amount_cents),
      evidenceRefs: JSON.parse(proposal.evidence_refs_json) as string[],
      policyId: proposal.policy_id,
    },
    payment,
    invoice,
    existingAllocation: existingAllocation
      ? { invoiceId: existingAllocation.invoice_id, amountCents: existingAllocation.amount_cents }
      : null,
    basis: basisOf(proposal),
  });
  const gateJson = JSON.stringify({
    permitted: gate.permitted,
    requiresHumanApproval: gate.requiresHumanApproval,
    reasons: gate.reasons,
    detail: gate.detail,
    engineCreditCents: gate.creditCents.toString(),
  });

  if (input.decision === "approved" && !gate.permitted) {
    // Refusal is itself an immutable decision: the proposal and the reason both persist.
    await batch(input.db, [
      input.db
        .prepare(
          `UPDATE proposals SET state = 'refused_by_policy', decided_at = ?, decided_by = ?, decision_note = ?
            WHERE id = ? AND state = 'awaiting_approval'`,
        )
        .bind(input.now, input.decidedBy, gate.detail.join("; ").slice(0, 500), proposal.id),
      journalStatement(input.db, {
        id: `jr:${proposal.id}:refused`,
        merchantId: input.merchantId,
        entityType: "proposal",
        entityId: proposal.id,
        action: "proposal.refused_by_policy",
        detail: { reasons: gate.reasons, detail: gate.detail, decidedBy: input.decidedBy, investigationId: proposal.investigation_id },
        at: input.now,
      }),
      decisionStatement(input.db, {
        proposalId: proposal.id,
        investigationId: proposal.investigation_id,
        decision: "refused_by_policy",
        decidedBy: input.decidedBy,
        note: gate.detail.join("; ").slice(0, 500),
        policyId: input.policy.policyId,
        gateJson,
        allocationId: null,
        journalId: `jr:${proposal.id}:refused`,
        at: input.now,
      }),
      eventStatement(input.db, {
        investigationId: proposal.investigation_id,
        id: `ev:${proposal.investigation_id}:approval-refused`,
        at: input.now,
        type: "proposal.refused_by_policy",
        summary: `Approval refused by the policy gate: ${gate.reasons.join(", ")}`,
        detail: { proposalId: proposal.id, reasons: gate.reasons, detail: gate.detail, decidedBy: input.decidedBy },
      }),
      input.db
        .prepare(
          `UPDATE investigations SET state = 'resolved', disposition = 'refused_by_policy',
             lease_holder = NULL, lease_expires_at = NULL, finished_at = ?, updated_at = ?
           WHERE id = ? AND state = 'awaiting_approval'`,
        )
        .bind(input.now, input.now, proposal.investigation_id),
    ]);
    return {
      ok: false,
      applied: false,
      state: "refused_by_policy",
      reason: `gate_refused:${gate.reasons.join(",")}`,
      allocationId: null,
      journalId: `jr:${proposal.id}:refused`,
      gateReasons: gate.reasons,
    };
  }

  if (input.decision === "rejected") {
    const results = await batch(input.db, [
      input.db
        .prepare(
          `UPDATE proposals SET state = 'rejected', decided_at = ?, decided_by = ?, decision_note = ?
            WHERE id = ? AND state = 'awaiting_approval'`,
        )
        .bind(input.now, input.decidedBy, input.note, proposal.id),
      journalStatement(input.db, {
        id: `jr:${proposal.id}:rejected`,
        merchantId: input.merchantId,
        entityType: "proposal",
        entityId: proposal.id,
        action: "proposal.rejected",
        detail: {
          decidedBy: input.decidedBy,
          note: input.note,
          investigationId: proposal.investigation_id,
          proposedAmountCents: proposal.amount_cents,
          invoiceId: proposal.invoice_id,
        },
        at: input.now,
      }),
      decisionStatement(input.db, {
        proposalId: proposal.id,
        investigationId: proposal.investigation_id,
        decision: "rejected",
        decidedBy: input.decidedBy,
        note: input.note,
        policyId: input.policy.policyId,
        gateJson,
        allocationId: null,
        journalId: `jr:${proposal.id}:rejected`,
        at: input.now,
      }),
      eventStatement(input.db, {
        investigationId: proposal.investigation_id,
        id: `ev:${proposal.investigation_id}:rejected`,
        at: input.now,
        type: "proposal.rejected",
        summary: `Rejected by ${input.decidedBy}. No accounting entry was written.`,
        detail: { proposalId: proposal.id, note: input.note, decidedBy: input.decidedBy },
      }),
      input.db
        .prepare(
          `UPDATE investigations SET state = 'resolved', disposition = 'rejected_by_operator',
             lease_holder = NULL, lease_expires_at = NULL, finished_at = ?, updated_at = ?
           WHERE id = ? AND state = 'awaiting_approval'`,
        )
        .bind(input.now, input.now, proposal.investigation_id),
    ]);
    const applied = (results[0]?.meta.changes ?? 0) > 0;
    return {
      ok: applied,
      applied,
      state: applied ? "rejected" : "already_decided",
      reason: applied ? "rejected" : "already_decided",
      allocationId: null,
      journalId: applied ? `jr:${proposal.id}:rejected` : null,
      gateReasons: gate.reasons,
    };
  }

  // --- approval -----------------------------------------------------------
  const allocationId = `alloc:${proposal.payment_id}`;
  const journalId = `jr:${proposal.payment_id}:approved`;
  const approvedGateJson = gateJson;
  const results = await batch(input.db, [
    input.db
      .prepare(
        `UPDATE proposals SET state = 'approved', decided_at = ?, decided_by = ?, decision_note = ?, applied_allocation_id = ?
          WHERE id = ? AND state = 'awaiting_approval'`,
      )
      .bind(input.now, input.decidedBy, input.note, allocationId, proposal.id),
    // Runs after the UPDATE in the same transaction, so the guard sees state='approved'.
    allocationStatement(input.db, {
      allocationId,
      proposalId: proposal.id,
      decidedBy: input.decidedBy,
      paymentId: proposal.payment_id,
      invoiceId: proposal.invoice_id as string,
      reason: "human_approved",
      now: input.now,
    }),
    invoiceRollupStatement(input.db, proposal.invoice_id as string, input.now),
    input.db
      .prepare(`UPDATE payments SET state = 'reconciled', updated_at = ? WHERE id = ?`)
      .bind(input.now, proposal.payment_id),
    journalStatement(input.db, {
      id: journalId,
      merchantId: input.merchantId,
      entityType: "payment",
      entityId: proposal.payment_id,
      action: "payment.human_approved_allocation",
      detail: {
        investigationId: proposal.investigation_id,
        proposalId: proposal.id,
        invoiceId: proposal.invoice_id,
        creditCents: gate.creditCents.toString(),
        toleranceAppliedCents: gate.toleranceAppliedCents.toString(),
        decidedBy: input.decidedBy,
        policyId: input.policy.policyId,
        note: input.note,
        evidenceRefs: JSON.parse(proposal.evidence_refs_json) as string[],
      },
      at: input.now,
    }),
    decisionStatement(input.db, {
      proposalId: proposal.id,
      investigationId: proposal.investigation_id,
      decision: "approved",
      decidedBy: input.decidedBy,
      note: input.note,
      policyId: input.policy.policyId,
      gateJson: approvedGateJson,
      allocationId,
      journalId,
      at: input.now,
    }),
    eventStatement(input.db, {
      investigationId: proposal.investigation_id,
      id: `ev:${proposal.investigation_id}:approved`,
      at: input.now,
      type: "proposal.approved",
      summary: `Approved by ${input.decidedBy}: ${gate.creditCents} cents credited to the invoice and journaled.`,
      detail: {
        proposalId: proposal.id,
        allocationId,
        journalId,
        creditCents: gate.creditCents.toString(),
        toleranceAppliedCents: gate.toleranceAppliedCents.toString(),
        decidedBy: input.decidedBy,
      },
    }),
    input.db
      .prepare(
        `UPDATE investigations SET state = 'resolved', disposition = 'approved_by_operator',
           lease_holder = NULL, lease_expires_at = NULL, finished_at = ?, updated_at = ?
         WHERE id = ? AND state = 'awaiting_approval'`,
      )
      .bind(input.now, input.now, proposal.investigation_id),
    // The exception this investigation was opened for is now genuinely closed.
    input.db
      .prepare(
        `UPDATE exceptions SET status = 'resolved', updated_at = ?
          WHERE payment_id = ? AND status = 'open'`,
      )
      .bind(input.now, proposal.payment_id),
  ]);

  const applied = (results[0]?.meta.changes ?? 0) > 0;
  return {
    ok: applied,
    applied,
    state: applied ? "approved" : "already_decided",
    reason: applied ? "approved" : "already_decided",
    allocationId: applied ? allocationId : proposal.applied_allocation_id,
    journalId: applied ? journalId : null,
    gateReasons: gate.reasons,
  };
}
