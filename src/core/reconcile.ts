/**
 * Deterministic reconciliation engine.
 *
 * Properties this module guarantees (each is covered by a test):
 *   1. Purity — no clock, no network, no randomness. Identical inputs produce
 *      identical output, byte for byte.
 *   2. Idempotency — re-ingesting a transfer whose `ingestKey` is already
 *      recorded produces `duplicate_ignored` and changes no invoice state.
 *   3. No guessing — an unvalued transfer never moves an invoice balance, and an
 *      unreferenced transfer is never auto-allocated.
 *   4. Conservation — cents credited to invoices plus recorded excess always
 *      equal the valued amount.
 */

import type {
  InvoiceRecord,
  InvoiceStateAfterRun,
  InvoiceStatus,
  ReconcileDecision,
  ReconcileReasonCode,
  ReconciliationOutcome,
  ReconciliationRun,
  TransferFact,
  Valuation,
} from "./types.ts";
import { findAcceptedMint } from "./policy.ts";
import type { MerchantPolicy } from "./policy.ts";

export interface ReconcileInput {
  readonly runId: string;
  readonly createdAt: string;
  readonly policy: MerchantPolicy;
  readonly invoices: readonly InvoiceRecord[];
  readonly transfers: readonly TransferFact[];
  /** Valuations keyed by `TransferFact.ingestKey`. */
  readonly valuations: ReadonlyMap<string, Valuation>;
  /** Ingest keys already durably recorded before this run. */
  readonly alreadyIngested: readonly string[];
  /** Invoice balances carried in from durable storage, keyed by invoice id. */
  readonly openingPaidCents?: ReadonlyMap<string, bigint>;
}

interface InvoiceState {
  readonly invoice: InvoiceRecord;
  paidCents: bigint;
  toleranceAppliedCents: bigint;
}

const OUTCOME_APPROVAL: Record<ReconciliationOutcome, boolean> = {
  applied_paid: false,
  applied_partial: false,
  applied_overpaid: true,
  unidentified_payment: true,
  rejected_unsupported_mint: true,
  blocked_unpriced: true,
  pending_confirmation: false,
  duplicate_ignored: false,
};

function statusFor(paidCents: bigint, dueCents: bigint, toleranceCents: bigint): InvoiceStatus {
  if (paidCents === 0n) return "open";
  // Settlement is satisfied when the residual shortfall is inside the tolerance
  // declared on the invoice. The paid amount itself is never adjusted.
  return paidCents + toleranceCents >= dueCents ? "paid" : "partially_paid";
}

function sortKey(fact: TransferFact): string {
  const block = fact.blockTime === null ? "zzzzzzzzzz" : String(fact.blockTime).padStart(10, "0");
  return `${block}:${String(fact.slot).padStart(12, "0")}:${fact.ingestKey}`;
}

function unpricedValuation(): Valuation {
  return {
    status: "unpriced",
    valueUsdMicros: null,
    valueCents: null,
    price: null,
    reasonCode: "price_unavailable",
    detail: "no valuation was supplied for this transfer",
  };
}

export function reconcile(input: ReconcileInput): ReconciliationRun {
  const { policy } = input;
  const states = new Map<string, InvoiceState>();
  for (const invoice of input.invoices) {
    const opening = input.openingPaidCents?.get(invoice.id) ?? 0n;
    states.set(invoice.id, { invoice, paidCents: opening, toleranceAppliedCents: 0n });
  }

  const byReference = new Map<string, InvoiceState>();
  for (const state of states.values()) {
    byReference.set(state.invoice.reference, state);
  }

  const seen = new Set(input.alreadyIngested);
  const decisions: ReconcileDecision[] = [];

  for (const fact of [...input.transfers].sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1))) {
    const valuation = input.valuations.get(fact.ingestKey) ?? unpricedValuation();

    if (seen.has(fact.ingestKey)) {
      decisions.push(
        base(fact, policy, {
          outcome: "duplicate_ignored",
          reasonCodes: ["duplicate_ingest"],
          valuation,
        }),
      );
      continue;
    }
    seen.add(fact.ingestKey);

    if (valuation.status === "unpriced" || valuation.valueCents === null) {
      decisions.push(blocked(fact, policy, valuation));
      continue;
    }

    decisions.push(apply(fact, policy, valuation, states, byReference));
  }

  const invoiceStates: InvoiceStateAfterRun[] = [...states.values()]
    .sort((a, b) => (a.invoice.invoiceNumber < b.invoice.invoiceNumber ? -1 : 1))
    .map((state) => ({
      invoiceId: state.invoice.id,
      invoiceNumber: state.invoice.invoiceNumber,
      amountDueCents: state.invoice.amountDueCents,
      paidCents: state.paidCents,
      toleranceAppliedCents: state.toleranceAppliedCents,
      status: statusFor(state.paidCents, state.invoice.amountDueCents, state.invoice.settlementToleranceCents),
    }));

  return {
    runId: input.runId,
    network: policy.network,
    createdAt: input.createdAt,
    policyId: policy.policyId,
    decisions,
    invoiceStates,
  };
}

function base(
  fact: TransferFact,
  policy: MerchantPolicy,
  overrides: {
    outcome: ReconciliationOutcome;
    reasonCodes: readonly ReconcileReasonCode[];
    valuation: Valuation;
    allocation?: ReconcileDecision["allocation"];
    excessCents?: bigint;
    remainingCents?: bigint | null;
    toleranceAppliedCents?: bigint;
    candidateInvoices?: ReconcileDecision["candidateInvoices"];
  },
): ReconcileDecision {
  return {
    ingestKey: fact.ingestKey,
    signature: fact.signature,
    outcome: overrides.outcome,
    reasonCodes: overrides.reasonCodes,
    valuation: overrides.valuation,
    allocation: overrides.allocation ?? null,
    excessCents: overrides.excessCents ?? 0n,
    remainingCents: overrides.remainingCents ?? null,
    toleranceAppliedCents: overrides.toleranceAppliedCents ?? 0n,
    candidateInvoices: overrides.candidateInvoices ?? [],
    humanApprovalRequired: OUTCOME_APPROVAL[overrides.outcome],
    policyId: policy.policyId,
  };
}

function blocked(
  fact: TransferFact,
  policy: MerchantPolicy,
  valuation: Valuation,
): ReconcileDecision {
  const reason = valuation.reasonCode ?? "price_unavailable";
  const outcome: ReconciliationOutcome =
    reason === "unsupported_mint"
      ? "rejected_unsupported_mint"
      : reason === "unconfirmed" || reason === "missing_block_time"
        ? "pending_confirmation"
        : "blocked_unpriced";
  return base(fact, policy, { outcome, reasonCodes: [reason], valuation });
}

function apply(
  fact: TransferFact,
  policy: MerchantPolicy,
  valuation: Valuation,
  states: Map<string, InvoiceState>,
  byReference: Map<string, InvoiceState>,
): ReconcileDecision {
  const valueCents = valuation.valueCents as bigint;

  const referenced: InvoiceState[] = [];
  for (const reference of fact.referenceCandidates) {
    const match = byReference.get(reference);
    if (match && !referenced.includes(match)) referenced.push(match);
  }

  if (referenced.length === 1) {
    const state = referenced[0] as InvoiceState;
    const outstanding = state.invoice.amountDueCents - state.paidCents;
    if (outstanding <= 0n) {
      // Money is real and is recorded, but it must not silently pay a second
      // invoice. Escalate instead of guessing.
      return base(fact, policy, {
        outcome: "unidentified_payment",
        reasonCodes: ["reference_already_settled"],
        valuation,
        excessCents: valueCents,
        remainingCents: 0n,
      });
    }
    // Credit is capped by what the invoice still needs. The tolerance below never
    // increases the credit: it only decides whether the residual shortfall is
    // acceptable as settlement.
    const credit = valueCents < outstanding ? valueCents : outstanding;
    const excess = valueCents - credit;
    state.paidCents += credit;
    const remaining = state.invoice.amountDueCents - state.paidCents;

    const tolerance = state.invoice.settlementToleranceCents;
    const settledByTolerance = remaining > 0n && remaining <= tolerance;
    if (settledByTolerance) state.toleranceAppliedCents += remaining;

    const reasonCodes: ReconcileReasonCode[] = ["reference_match"];
    if (excess > 0n) reasonCodes.push("overpayment");
    else if (remaining === 0n) reasonCodes.push("exact_match", "settled");
    else if (settledByTolerance) reasonCodes.push("partial_payment", "settled_within_tolerance");
    else reasonCodes.push("partial_payment");

    const outcome: ReconciliationOutcome =
      excess > 0n
        ? "applied_overpaid"
        : remaining === 0n || settledByTolerance
          ? "applied_paid"
          : "applied_partial";

    return base(fact, policy, {
      outcome,
      reasonCodes,
      valuation,
      allocation: {
        invoiceId: state.invoice.id,
        invoiceNumber: state.invoice.invoiceNumber,
        amountCents: credit,
        reason: "reference",
      },
      excessCents: excess,
      remainingCents: remaining,
      toleranceAppliedCents: settledByTolerance ? remaining : 0n,
    });
  }

  if (referenced.length > 1) {
    // Impossible for well-formed unique references; fail closed if it happens.
    return base(fact, policy, {
      outcome: "unidentified_payment",
      reasonCodes: ["reference_unknown"],
      valuation,
      excessCents: valueCents,
    });
  }

  const candidates = findCandidates(fact, policy, valuation, states);
  return base(fact, policy, {
    outcome: "unidentified_payment",
    reasonCodes: [
      fact.referenceCandidates.length === 0 ? "reference_missing" : "reference_unknown",
    ],
    valuation,
    excessCents: valueCents,
    candidateInvoices: candidates,
  });
}

/**
 * Candidate invoices for an unreferenced payment. Reported, never applied:
 * deciding that an unreferenced payment belongs to an invoice is exactly the
 * judgement LedgerHound escalates rather than guesses.
 */
function findCandidates(
  fact: TransferFact,
  policy: MerchantPolicy,
  valuation: Valuation,
  states: Map<string, InvoiceState>,
): ReconcileDecision["candidateInvoices"] {
  if (!findAcceptedMint(policy, fact.mint)) return [];
  const valueCents = valuation.valueCents as bigint;
  const window = policy.unreferencedCandidateWindowCents;
  const key = fact.mint.kind === "native" ? "native:SOL" : `spl:${fact.mint.address}`;

  return [...states.values()]
    .filter((state) => {
      const outstanding = state.invoice.amountDueCents - state.paidCents;
      if (outstanding <= 0n) return false;
      if (!state.invoice.acceptedMints.includes(key)) return false;
      const delta = outstanding > valueCents ? outstanding - valueCents : valueCents - outstanding;
      return delta <= window;
    })
    .sort((a, b) => (a.invoice.invoiceNumber < b.invoice.invoiceNumber ? -1 : 1))
    .map((state) => ({
      invoiceId: state.invoice.id,
      invoiceNumber: state.invoice.invoiceNumber,
      outstandingCents: state.invoice.amountDueCents - state.paidCents,
      dueAt: state.invoice.dueAt,
    }));
}

