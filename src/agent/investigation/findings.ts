/**
 * Schema validation for model findings.
 *
 * The rule beyond "does it parse": **the model may not invent evidence, amounts or
 * counterparties.** Every cited evidence reference must be one this investigation
 * actually gathered, every candidate invoice must exist, and a recommended allocation
 * must name an amount the deterministic engine also computes. Anything else is
 * rejected as a whole — a partly-trusted finding is how a fabricated figure reaches a
 * ledger.
 *
 * Unknown keys are rejected too, so a model cannot smuggle instructions or extra
 * fields into the persisted record.
 */

import type {
  FindingCandidate,
  FindingDisposition,
  FindingFact,
  FindingInference,
  FindingRecommendation,
  ModelFinding,
  RecommendedActionKind,
} from "./types.ts";

export interface FindingValidationContext {
  readonly investigationId: string;
  readonly exceptionId: string;
  readonly paymentId: string;
  readonly signature: string;
  readonly policyId: string;
  /** Evidence refs gathered during this investigation: the only citable set. */
  readonly evidenceRefs: readonly string[];
  /** Invoices the engine knows about, by id. */
  readonly invoices: Readonly<Record<string, { invoiceNumber: string; outstandingCents: string }>>;
  /** The engine's own figure for each candidate invoice, in USD cents. */
  readonly engineCreditCents: Readonly<Record<string, string>>;
}

export interface FindingValidationResult {
  readonly ok: boolean;
  readonly finding: ModelFinding | null;
  /** Machine-readable reasons, so a failure can be reported without prose. */
  readonly errors: readonly string[];
}

const DISPOSITIONS: readonly FindingDisposition[] = [
  "auto_resolved",
  "awaiting_approval",
  "escalated",
  "insufficient_evidence",
  "unsupported_asset",
  "no_action",
];
const ACTIONS: readonly RecommendedActionKind[] = ["allocate", "escalate", "no_action"];

const MAX_ITEMS = 12;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): string | null {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) return `unknown key: ${key}`;
  }
  return null;
}

function text(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) return null;
  return trimmed;
}

function stringArray(value: unknown, maxItems: number, maxLength: number): string[] | null {
  if (!Array.isArray(value) || value.length > maxItems) return null;
  const out: string[] = [];
  for (const entry of value) {
    const parsed = text(entry, 1, maxLength);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

export function validateFinding(raw: unknown, ctx: FindingValidationContext): FindingValidationResult {
  const errors: string[] = [];
  const fail = (reason: string): FindingValidationResult => ({ ok: false, finding: null, errors: [...errors, reason] });

  if (!isObject(raw)) return { ok: false, finding: null, errors: ["finding is not an object"] };

  const keyError = exactKeys(raw, [
    "summary",
    "facts",
    "inferences",
    "transactions",
    "candidateInvoices",
    "policyId",
    "uncertainty",
    "missingInformation",
    "recommendedAction",
    "approvalRequired",
    "approvalReason",
    "disposition",
  ]);
  if (keyError) return fail(keyError);

  const summary = text(raw.summary, 20, 900);
  if (summary === null) return fail("summary must be 20-900 characters of text");

  const uncertainty = text(raw.uncertainty, 5, 600);
  if (uncertainty === null) return fail("uncertainty must be 5-600 characters of text");

  const approvalReason = text(raw.approvalReason, 5, 400);
  if (approvalReason === null) return fail("approvalReason must be 5-400 characters of text");

  if (typeof raw.approvalRequired !== "boolean") return fail("approvalRequired must be a boolean");
  if (typeof raw.disposition !== "string" || !DISPOSITIONS.includes(raw.disposition as FindingDisposition)) {
    return fail(`disposition must be one of ${DISPOSITIONS.join(", ")}`);
  }
  if (raw.policyId !== ctx.policyId) {
    return fail(`policyId ${String(raw.policyId)} is not the active policy ${ctx.policyId}`);
  }

  // --- facts: every one must cite evidence this investigation actually gathered ---
  if (!Array.isArray(raw.facts) || raw.facts.length === 0 || raw.facts.length > MAX_ITEMS) {
    return fail(`facts must be 1-${MAX_ITEMS} items`);
  }
  const facts: FindingFact[] = [];
  for (const entry of raw.facts) {
    if (!isObject(entry)) return fail("each fact must be an object");
    const entryKeyError = exactKeys(entry, ["statement", "evidenceRef"]);
    if (entryKeyError) return fail(`fact: ${entryKeyError}`);
    const statement = text(entry.statement, 5, 400);
    const evidenceRef = text(entry.evidenceRef, 3, 300);
    if (statement === null) return fail("fact statement must be 5-400 characters");
    if (evidenceRef === null) return fail("fact evidenceRef must be a reference");
    if (!ctx.evidenceRefs.includes(evidenceRef)) {
      // A hallucinated or borrowed reference is a hard failure, not a warning.
      return fail(`unsupported evidence reference: ${evidenceRef}`);
    }
    facts.push({ statement, evidenceRef });
  }

  // --- inferences: same rule for their supporting basis ---
  const inferences: FindingInference[] = [];
  if (raw.inferences !== undefined) {
    if (!Array.isArray(raw.inferences) || raw.inferences.length > MAX_ITEMS) {
      return fail(`inferences must be at most ${MAX_ITEMS} items`);
    }
    for (const entry of raw.inferences) {
      if (!isObject(entry)) return fail("each inference must be an object");
      const entryKeyError = exactKeys(entry, ["statement", "basis"]);
      if (entryKeyError) return fail(`inference: ${entryKeyError}`);
      const statement = text(entry.statement, 5, 400);
      const basis = stringArray(entry.basis ?? [], MAX_ITEMS, 300);
      if (statement === null) return fail("inference statement must be 5-400 characters");
      if (basis === null) return fail("inference basis must be a list of references");
      for (const ref of basis) {
        if (!ctx.evidenceRefs.includes(ref)) return fail(`unsupported evidence reference: ${ref}`);
      }
      inferences.push({ statement, basis });
    }
  }

  const transactions = stringArray(raw.transactions ?? [], MAX_ITEMS, 120) ?? [];
  if (!transactions.includes(ctx.signature)) {
    // The payment under investigation is a fact, so it must appear.
    return fail(`transactions must include the investigated signature ${ctx.signature}`);
  }
  for (const signature of transactions) {
    if (signature !== ctx.signature) {
      return fail(`transaction ${signature} is not part of this investigation`);
    }
  }

  // --- candidate invoices must exist and carry the engine's own outstanding figure ---
  const candidateInvoices: FindingCandidate[] = [];
  if (raw.candidateInvoices !== undefined) {
    if (!Array.isArray(raw.candidateInvoices) || raw.candidateInvoices.length > MAX_ITEMS) {
      return fail(`candidateInvoices must be at most ${MAX_ITEMS} items`);
    }
    for (const entry of raw.candidateInvoices) {
      if (!isObject(entry)) return fail("each candidate invoice must be an object");
      const entryKeyError = exactKeys(entry, ["invoiceId", "invoiceNumber", "outstandingCents", "assessment"]);
      if (entryKeyError) return fail(`candidate invoice: ${entryKeyError}`);
      const invoiceId = text(entry.invoiceId, 3, 200);
      const assessment = text(entry.assessment, 3, 400);
      const outstanding = text(entry.outstandingCents, 1, 20);
      if (invoiceId === null) return fail("candidate invoiceId is invalid");
      if (assessment === null) return fail("candidate assessment must be 3-400 characters");
      if (outstanding === null) return fail("candidate outstandingCents must be a digit string");
      const known = ctx.invoices[invoiceId];
      if (!known) return fail(`unknown candidate invoice: ${invoiceId}`);
      if (!/^[0-9]+$/.test(outstanding)) return fail("candidate outstandingCents must be digits only");
      if (outstanding !== known.outstandingCents) {
        return fail(
          `candidate invoice ${invoiceId} claims ${outstanding} cents outstanding but the ledger says ${known.outstandingCents}`,
        );
      }
      candidateInvoices.push({
        invoiceId,
        invoiceNumber: known.invoiceNumber,
        outstandingCents: known.outstandingCents,
        assessment,
      });
    }
  }

  // --- the recommendation: amounts must match the engine, not the imagination ---
  if (!isObject(raw.recommendedAction)) return fail("recommendedAction is required");
  const actionKeyError = exactKeys(raw.recommendedAction, ["kind", "invoiceId", "amountCents", "rationale"]);
  if (actionKeyError) return fail(`recommendedAction: ${actionKeyError}`);
  const kind = raw.recommendedAction.kind;
  if (typeof kind !== "string" || !ACTIONS.includes(kind as RecommendedActionKind)) {
    return fail(`recommendedAction.kind must be one of ${ACTIONS.join(", ")}`);
  }
  const rationale = text(raw.recommendedAction.rationale, 10, 600);
  if (rationale === null) return fail("recommendedAction.rationale must be 10-600 characters");

  let invoiceId: string | null = null;
  let amountCents: string | null = null;
  if (kind === "allocate") {
    if (typeof raw.recommendedAction.invoiceId !== "string" || raw.recommendedAction.invoiceId.trim() === "") {
      return fail("an allocate recommendation must name an invoiceId");
    }
    invoiceId = raw.recommendedAction.invoiceId.trim();
    if (!ctx.invoices[invoiceId]) return fail(`allocate recommendation names an unknown invoice: ${invoiceId}`);
    if (typeof raw.recommendedAction.amountCents !== "string") {
      return fail("an allocate recommendation must name amountCents as a digit string");
    }
    amountCents = raw.recommendedAction.amountCents.trim();
    if (!/^[0-9]+$/.test(amountCents)) return fail("amountCents must be digits only");
    const engineCredit = ctx.engineCreditCents[invoiceId];
    if (engineCredit === undefined) return fail(`no engine valuation exists for invoice ${invoiceId}`);
    if (amountCents !== engineCredit) {
      return fail(`amountCents ${amountCents} does not match the engine's credit ${engineCredit}`);
    }
  }

  const recommendedAction: FindingRecommendation = {
    kind: kind as RecommendedActionKind,
    invoiceId,
    amountCents,
    rationale,
  };

  const missingInformation = stringArray(raw.missingInformation ?? [], MAX_ITEMS, 300);
  if (missingInformation === null) return fail("missingInformation must be a list of short strings");

  return {
    ok: true,
    errors: [],
    finding: {
      summary,
      facts,
      inferences,
      transactions,
      candidateInvoices,
      policyId: ctx.policyId,
      uncertainty,
      missingInformation,
      recommendedAction,
      approvalRequired: raw.approvalRequired,
      approvalReason,
      disposition: raw.disposition as FindingDisposition,
    },
  };
}

/**
 * Extracts a JSON object from a model reply. Models wrap JSON in prose or fences even
 * when told not to; that is normalisation, not leniency — the result still has to pass
 * `validateFinding`.
 */
export function extractJsonObject(content: string): { ok: boolean; value: unknown; error: string | null } {
  const trimmed = content.trim();
  const candidates = [trimmed];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(trimmed.slice(firstBrace, lastBrace + 1));

  for (const candidate of candidates) {
    if (!candidate.startsWith("{")) continue;
    try {
      return { ok: true, value: JSON.parse(candidate) as unknown, error: null };
    } catch {
      // try the next candidate
    }
  }
  return { ok: false, value: null, error: "no JSON object found in the model reply" };
}
