/**
 * Deterministic action enforcement.
 *
 * This layer is deliberately independent of the model and of the investigation runner.
 * It takes a *proposed* action plus the authoritative accounting state read fresh from
 * the database, and decides whether the action is permitted, whether a human is
 * required, and what the engine's own figures are.
 *
 * Rules encoded here:
 *
 *  - The model may never name a credit amount. It may only name an invoice; the amount
 *    is recomputed from the ledger. If the two disagree, the proposal is refused
 *    (`amount_mismatch`).
 *  - `allocate` always requires human approval. Only `escalate` and `no_action` are
 *    auto-permitted, and they write no accounting state at all.
 *  - A proposal is refused if the payment was already allocated, the invoice is no
 *    longer open, the asset is not one the invoice accepts, the evidence the finding
 *    relied on is missing, or the accounting basis moved since the proposal was made.
 */

import type { MerchantPolicy } from "../../core/policy.ts";
import type { InvoiceRow, PaymentRow } from "../../db/rows.ts";

export type GateReason =
  | "ok_requires_human_approval"
  | "ok_auto_no_ledger_write"
  | "unknown_action"
  | "merchant_mismatch"
  | "payment_not_found"
  | "payment_unvalued"
  | "payment_already_allocated"
  | "invoice_not_found"
  | "invoice_not_open"
  | "invoice_asset_mismatch"
  | "amount_mismatch"
  | "missing_evidence"
  | "policy_mismatch"
  | "stale_proposal";

/** The complete set of actions that may conclude without a human decision. */
export const AUTO_PERMITTED_ACTIONS = ["escalate", "no_action"] as const;
export type AutoPermittedAction = (typeof AUTO_PERMITTED_ACTIONS)[number];

/** Actions that can ever change an accounting balance. Always human-gated. */
export const LEDGER_WRITING_ACTIONS = ["allocate"] as const;

export interface ProposalIntent {
  readonly kind: string;
  readonly paymentId: string;
  readonly invoiceId: string | null;
  readonly amountCents: bigint;
  readonly evidenceRefs: readonly string[];
  readonly policyId: string;
}

export interface GateInput {
  readonly policy: MerchantPolicy;
  readonly merchantId: string;
  readonly intent: ProposalIntent;
  readonly payment: PaymentRow | null;
  readonly invoice: InvoiceRow | null;
  readonly existingAllocation: { invoiceId: string; amountCents: number } | null;
  /** Accounting values captured when the proposal was created, if this is a re-check. */
  readonly basis?: { paymentValueCents: number | null; invoicePaidCents: number | null } | null;
}

export interface GateResult {
  readonly permitted: boolean;
  readonly requiresHumanApproval: boolean;
  /** True only for actions that change no accounting state. */
  readonly autoApply: boolean;
  readonly creditCents: bigint;
  readonly toleranceAppliedCents: bigint;
  readonly remainingCents: bigint;
  readonly reasons: readonly GateReason[];
  readonly detail: readonly string[];
}

/**
 * The engine's allocation arithmetic for one payment against one invoice.
 *
 * Mirrors `core/reconcile.ts#apply` exactly (credit = min(value, outstanding); the
 * tolerance only decides settlement, never the credit). The policy test asserts parity
 * with the reconciler for the same inputs, so this cannot drift into a second, subtly
 * different definition of a payment.
 */
export function engineAllocation(input: {
  valueCents: bigint;
  invoiceAmountDueCents: bigint;
  invoicePaidCents: bigint;
  settlementToleranceCents: bigint;
}): {
  creditCents: bigint;
  remainingCents: bigint;
  toleranceAppliedCents: bigint;
  settles: boolean;
} {
  const outstanding = input.invoiceAmountDueCents - input.invoicePaidCents;
  const capped = outstanding > 0n ? outstanding : 0n;
  const creditCents = input.valueCents < capped ? input.valueCents : capped;
  const remainingCents = outstanding - creditCents;
  const toleranceAppliedCents =
    remainingCents > 0n && remainingCents <= input.settlementToleranceCents ? remainingCents : 0n;
  return {
    creditCents,
    remainingCents,
    toleranceAppliedCents,
    settles: remainingCents <= 0n || toleranceAppliedCents > 0n,
  };
}

function refuse(
  reasons: GateReason | readonly GateReason[],
  detail: string | readonly string[],
  creditCents = 0n,
): GateResult {
  return {
    permitted: false,
    requiresHumanApproval: true,
    autoApply: false,
    creditCents,
    toleranceAppliedCents: 0n,
    remainingCents: 0n,
    reasons: Array.isArray(reasons) ? reasons : [reasons as GateReason],
    detail: Array.isArray(detail) ? detail : [detail as string],
  };
}

export function evaluateProposal(input: GateInput): GateResult {
  const { intent, policy } = input;

  if (intent.kind !== "allocate" && intent.kind !== "escalate" && intent.kind !== "no_action") {
    return refuse(["unknown_action"], `action ${intent.kind} is not in the permitted set`);
  }
  if (intent.policyId !== policy.policyId) {
    return refuse(["policy_mismatch"], `proposal cites policy ${intent.policyId}, active policy is ${policy.policyId}`);
  }

  // Non-ledger actions: permitted without a human, and explicitly so.
  if (intent.kind !== "allocate") {
    return {
      permitted: true,
      requiresHumanApproval: false,
      autoApply: true,
      creditCents: 0n,
      toleranceAppliedCents: 0n,
      remainingCents: 0n,
      reasons: ["ok_auto_no_ledger_write"],
      detail: [`${intent.kind} changes no balance, so it needs no approval`],
    };
  }

  const { payment, invoice, existingAllocation } = input;
  if (!payment) return refuse(["payment_not_found"], "the payment named by the proposal does not exist");
  if (payment.merchant_id !== input.merchantId) {
    return refuse(["merchant_mismatch"], "the payment does not belong to this merchant");
  }
  if (payment.value_cents === null) {
    return refuse(["payment_unvalued"], "the payment has no valuation, so no amount can be credited");
  }
  if (existingAllocation) {
    return refuse(["payment_already_allocated"], `the payment is already allocated to ${existingAllocation.invoiceId}`);
  }
  if (intent.invoiceId === null) {
    return refuse(["invoice_not_found"], "an allocate proposal must name an invoice");
  }
  if (!invoice) return refuse(["invoice_not_found"], "the invoice named by the proposal does not exist");
  if (invoice.merchant_id !== input.merchantId) {
    return refuse(["merchant_mismatch"], "the invoice does not belong to this merchant");
  }
  if (invoice.status !== "open" && invoice.status !== "partially_paid") {
    return refuse(["invoice_not_open"], `invoice ${invoice.invoice_number} is ${invoice.status}, not payable`);
  }
  if (!(JSON.parse(invoice.accepted_mints_json) as string[]).includes(payment.mint)) {
    return refuse(["invoice_asset_mismatch"], `invoice ${invoice.invoice_number} does not accept ${payment.mint}`);
  }
  if (!intent.evidenceRefs.includes(`payment:${payment.id}`)) {
    return refuse(["missing_evidence"], "a proposal must cite the payment evidence it relies on");
  }

  // Recompute from the ledger. The model's number is never trusted.
  const computed = engineAllocation({
    valueCents: BigInt(payment.value_cents),
    invoiceAmountDueCents: BigInt(invoice.amount_due_cents),
    invoicePaidCents: BigInt(invoice.paid_cents),
    settlementToleranceCents: BigInt(invoice.settlement_tolerance_cents),
  });

  if (intent.amountCents !== computed.creditCents) {
    return refuse(
      ["amount_mismatch"],
      `proposal claims ${intent.amountCents} cents but the engine computes ${computed.creditCents}`,
      computed.creditCents,
    );
  }

  // Staleness: the world must not have moved between proposal and decision.
  if (input.basis) {
    const valueMoved = input.basis.paymentValueCents !== payment.value_cents;
    const invoiceMoved = input.basis.invoicePaidCents !== invoice.paid_cents;
    if (valueMoved || invoiceMoved) {
      return refuse(
        ["stale_proposal"],
        `accounting state changed since the proposal (payment value ${String(input.basis.paymentValueCents)} -> ${payment.value_cents}, invoice paid ${String(input.basis.invoicePaidCents)} -> ${invoice.paid_cents})`,
        computed.creditCents,
      );
    }
  }

  return {
    permitted: true,
    requiresHumanApproval: true,
    autoApply: false,
    creditCents: computed.creditCents,
    toleranceAppliedCents: computed.toleranceAppliedCents,
    remainingCents: computed.remainingCents,
    reasons: ["ok_requires_human_approval"],
    detail: [
      `engine credit ${computed.creditCents} cents to ${invoice.invoice_number}`,
      computed.toleranceAppliedCents > 0n
        ? `${computed.toleranceAppliedCents} cents of declared tolerance would be applied to settle`
        : "no tolerance is needed",
    ],
  };
}
