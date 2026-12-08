/**
 * The autonomous investigation domain.
 *
 * Three separations this file exists to enforce:
 *
 *  1. **State is explicit.** An investigation moves through a fixed set of states and
 *     only legal transitions are applied; nothing advances by implication.
 *  2. **The model proposes, the engine decides.** A finding is model output and is
 *     untrusted until `validateFinding` accepts it; a proposal is the only path from
 *     a finding to an accounting effect, and it is gated deterministically.
 *  3. **The timeline is data.** Every step the UI or the report shows is an appended
 *     event row, not a rendering choice.
 */

export type InvestigationState =
  /** Discovered, waiting for a worker to claim it. */
  | "queued"
  /** A worker holds the lease and is responsible for the outcome. */
  | "claimed"
  /** Inference is running; tool calls are being chosen by the model. */
  | "investigating"
  /** All evidence the investigation is going to have has been captured. */
  | "evidence_gathered"
  /** A schema-validated finding exists and a proposal has been derived. */
  | "recommendation_produced"
  /** A human must decide; no accounting state has changed. */
  | "awaiting_approval"
  /** Concluded: approved-and-applied, or deliberately closed with no action. */
  | "resolved"
  /** Not concluded, but not failed: out of budget, provider down, retry later. */
  | "deferred"
  /** Concluded unsuccessfully; nothing was written. */
  | "failed"
  /** Stopped by a hard budget limit. Distinct from failure: the cause is spending. */
  | "budget_exhausted";

export const TERMINAL_STATES: readonly InvestigationState[] = ["resolved", "failed", "budget_exhausted"];

export const STATE_DESCRIPTIONS: Readonly<Record<InvestigationState, string>> = {
  queued: "Queued — waiting for an investigator to pick it up.",
  claimed: "Claimed — an investigator is working on it.",
  investigating: "Investigating — the model is choosing which evidence to gather.",
  evidence_gathered: "Evidence gathered — the evidence set for this pass is complete.",
  recommendation_produced: "Recommendation produced — independently checked against policy.",
  awaiting_approval: "Awaiting approval — a person must decide. Nothing has been credited.",
  resolved: "Resolved — concluded. Any accounting effect is shown with its journal entry.",
  deferred: "Deferred — retried later. Nothing was lost and nothing was written.",
  failed: "Failed — no usable conclusion. Nothing was written.",
  budget_exhausted: "Budget exhausted — inference or tool budget ran out. Nothing was written.",
};

/** Which states may follow which. Everything absent is refused. */
const TRANSITIONS: Readonly<Record<InvestigationState, readonly InvestigationState[]>> = {
  queued: ["claimed", "deferred", "failed"],
  claimed: ["investigating", "deferred", "failed", "budget_exhausted"],
  investigating: ["evidence_gathered", "deferred", "failed", "budget_exhausted"],
  evidence_gathered: ["recommendation_produced", "deferred", "failed"],
  recommendation_produced: ["awaiting_approval", "resolved", "deferred", "failed"],
  awaiting_approval: ["resolved", "deferred", "failed"],
  // Terminal states are not resurrected in place: a changed exception produces a new
  // investigation with a new fingerprint.
  resolved: [],
  deferred: ["queued", "failed", "budget_exhausted"],
  failed: ["queued"],
  budget_exhausted: ["queued"],
};

export class IllegalTransition extends Error {
  readonly from: InvestigationState;
  readonly to: InvestigationState;
  constructor(from: InvestigationState, to: InvestigationState) {
    super(`investigation cannot move from ${from} to ${to}`);
    this.name = "IllegalTransition";
    this.from = from;
    this.to = to;
  }
}

export function canTransition(from: InvestigationState, to: InvestigationState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: InvestigationState, to: InvestigationState): void {
  if (!canTransition(from, to)) throw new IllegalTransition(from, to);
}

export function isTerminal(state: InvestigationState): boolean {
  return TERMINAL_STATES.includes(state);
}

/** States a worker may claim. `deferred` becomes claimable once its retry time arrives. */
export function isClaimable(state: InvestigationState): boolean {
  return state === "queued" || state === "deferred";
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

export interface InvestigationLimits {
  /** Model inference turns (a turn ends with either tool calls or a final answer). */
  readonly maxTurns: number;
  readonly maxToolCalls: number;
  /** Wall clock for one execution attempt. */
  readonly maxElapsedMs: number;
  /** Inference spend for one investigation, in USD micro-units. */
  readonly maxCostMicros: number;
  /** CoinGecko calls one investigation may make. */
  readonly maxPriceCalls: number;
  /** Total paid inference Phase 2 validation may consume, in USD micro-units. */
  readonly aggregateCostCapMicros: number;
  /** How many executions one investigation may have before it stops being retried. */
  readonly maxAttempts: number;
  /** Claim lease: long enough to cover an execution, short enough to recover quickly. */
  readonly leaseSeconds: number;
}

/**
 * Defaults are deliberately small, and were adjusted once — with measurement — in Phase 2.1.
 *
 * Phase 2 shipped `maxTurns: 3` because the only investigator available then was a scripted
 * model that used exactly three turns. Real models spend one turn per tool call and one turn
 * to conclude, so three turns means at most two tools: measured live, every capable model hit
 * `turn_budget_exhausted` mid-investigation. Six turns allows five discriminating calls plus a
 * conclusion, while `maxToolCalls` and the cost cap still bound the work.
 *
 * `maxCostMicros` moves from $0.05 to $0.15 for the same reason: a six-turn run on the most
 * expensive candidate measured about $0.015 per turn, so the old cap would have stopped the
 * most capable model part-way and quietly biased the product toward cheaper ones. The
 * aggregate cap for the whole Phase 2.1 validation stays at $5.
 */
export const DEFAULT_LIMITS: InvestigationLimits = {
  maxTurns: 6,
  maxToolCalls: 8,
  maxElapsedMs: 90_000,
  maxCostMicros: 150_000,
  maxPriceCalls: 3,
  aggregateCostCapMicros: 5_000_000,
  maxAttempts: 3,
  leaseSeconds: 180,
};

// ---------------------------------------------------------------------------
// Findings (model output, untrusted until validated)
// ---------------------------------------------------------------------------

export type FindingDisposition =
  | "auto_resolved"
  | "awaiting_approval"
  | "escalated"
  | "insufficient_evidence"
  | "unsupported_asset"
  | "no_action";

export type RecommendedActionKind = "allocate" | "escalate" | "no_action";

export interface FindingFact {
  readonly statement: string;
  /** Must be one of the evidence refs this investigation actually gathered. */
  readonly evidenceRef: string;
}

export interface FindingInference {
  readonly statement: string;
  readonly basis: readonly string[];
}

export interface FindingCandidate {
  readonly invoiceId: string;
  readonly invoiceNumber: string;
  readonly outstandingCents: string;
  readonly assessment: string;
}

export interface FindingRecommendation {
  readonly kind: RecommendedActionKind;
  readonly invoiceId: string | null;
  readonly amountCents: string | null;
  readonly rationale: string;
}

/**
 * What the model must return. Identity, provider, usage and cost are *not* part of
 * the model's contract: LedgerHound stamps those from what the provider actually
 * reported, so a model cannot claim its own provenance or cost.
 */
export interface ModelFinding {
  readonly summary: string;
  readonly facts: readonly FindingFact[];
  readonly inferences: readonly FindingInference[];
  readonly transactions: readonly string[];
  readonly candidateInvoices: readonly FindingCandidate[];
  readonly policyId: string;
  readonly uncertainty: string;
  readonly missingInformation: readonly string[];
  readonly recommendedAction: FindingRecommendation;
  readonly approvalRequired: boolean;
  readonly approvalReason: string;
  readonly disposition: FindingDisposition;
}

export interface Finding extends ModelFinding {
  readonly schemaVersion: string;
  readonly investigationId: string;
  readonly exceptionId: string;
  readonly paymentId: string;
  /** Every evidence ref the finding cites, resolved and de-duplicated. */
  readonly evidenceIds: readonly string[];
  readonly model: { readonly provider: string; readonly name: string };
  readonly usage: {
    readonly turns: number;
    readonly toolCalls: number;
    readonly priceCalls: number;
    readonly promptTokens: number | null;
    readonly completionTokens: number | null;
    readonly costMicros: number;
    readonly costReportedByProvider: boolean;
    readonly latencyMs: number;
  };
}

export const FINDING_SCHEMA_VERSION = "ledgerhound.finding.v1";

// ---------------------------------------------------------------------------
// Proposals (the only path to an accounting effect)
// ---------------------------------------------------------------------------

export type ProposalKind = "allocate" | "escalate" | "no_action";

export type ProposalState =
  | "awaiting_approval"
  | "approved"
  | "rejected"
  /** The gate refused it at decision time (stale, duplicate, amount mismatch). */
  | "refused_by_policy"
  /** Withdrawn because the underlying accounting state changed before a decision. */
  | "withdrawn";

export interface ProposalRecord {
  readonly id: string;
  readonly investigationId: string;
  readonly merchantId: string;
  readonly paymentId: string;
  readonly invoiceId: string | null;
  readonly kind: ProposalKind;
  readonly amountCents: number;
  readonly toleranceCents: number;
  readonly policyId: string;
  readonly state: ProposalState;
  readonly gateJson: string;
  readonly basisJson: string;
  readonly rationale: string;
  readonly evidenceRefsJson: string;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  readonly decisionNote: string | null;
  readonly appliedAllocationId: string | null;
}

/** What an approval decision concludes. Written once, never edited. */
export interface ProposalDecisionRecord {
  readonly id: string;
  readonly proposalId: string;
  readonly investigationId: string;
  readonly decision: "approved" | "rejected" | "refused_by_policy";
  readonly decidedBy: string;
  readonly note: string | null;
  readonly policyId: string;
  readonly gateJson: string;
  readonly allocationId: string | null;
  readonly journalId: string | null;
  readonly at: string;
}
