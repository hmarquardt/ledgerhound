/**
 * Investigation persistence.
 *
 * Every write here is either a compare-and-swap or an append:
 *
 *   - state changes carry the expected previous state *and* the lease holder, so two
 *     workers cannot both advance the same investigation and a superseded worker
 *     cannot write;
 *   - claims are a single UPDATE whose WHERE clause is the whole claim rule (claimable
 *     state, attempts left, lease free), so the database decides who wins;
 *   - timeline events, evidence and findings are insert-only.
 *
 * Amounts stay integers. Proposals store cents as INTEGER and evidence as opaque
 * references; nothing here interprets money.
 */

import type { D1Like } from "./d1.ts";
import { all, batch, first, run } from "./d1.ts";
import type { D1Statement } from "./d1.ts";
import type { InvestigationState } from "../agent/investigation/types.ts";
import { assertTransition } from "../agent/investigation/types.ts";

export interface InvestigationRow {
  id: string;
  merchant_id: string;
  exception_id: string;
  payment_id: string;
  trigger: string;
  state: string;
  attempts: number;
  fingerprint: string;
  lease_holder: string | null;
  lease_expires_at: number | null;
  turns_used: number;
  tool_calls_used: number;
  price_calls_used: number;
  cost_micros: number;
  context_json: string | null;
  disposition: string | null;
  defer_reason: string | null;
  error: string | null;
  model: string | null;
  provider: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface InvestigationEventRow {
  seq: number;
  id: string;
  investigation_id: string;
  at: string;
  type: string;
  summary: string;
  detail_json: string;
}

export interface InvestigationEvidenceRow {
  id: string;
  investigation_id: string;
  at: string;
  kind: string;
  source_ref: string;
  endpoint: string | null;
  as_of_unix: number | null;
  payload_json: string;
  payload_sha256: string;
}

export interface FindingRow {
  investigation_id: string;
  schema_version: string;
  payload_json: string;
  disposition: string;
  requires_approval: number;
  model: string;
  provider: string;
  validated_at: string;
}

export interface ProposalRow {
  id: string;
  investigation_id: string;
  merchant_id: string;
  payment_id: string;
  invoice_id: string | null;
  kind: string;
  amount_cents: number;
  tolerance_cents: number;
  policy_id: string;
  state: string;
  gate_json: string;
  basis_json: string;
  rationale: string;
  evidence_refs_json: string;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  decision_note: string | null;
  applied_allocation_id: string | null;
}

export interface NewEvent {
  readonly id: string;
  readonly at: string;
  readonly type: string;
  readonly summary: string;
  readonly detail: Record<string, unknown>;
}

function eventStatement(db: D1Like, investigationId: string, event: NewEvent): D1Statement {
  return db
    .prepare(
      `INSERT INTO investigation_events (id, investigation_id, at, type, summary, detail_json)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    )
    .bind(event.id, investigationId, event.at, event.type, event.summary.slice(0, 400), JSON.stringify(event.detail));
}

/**
 * Appends timeline events. The ids are derived from the investigation and the step, so
 * a retried execution cannot duplicate a step in the timeline.
 */
export async function appendEvents(db: D1Like, investigationId: string, events: readonly NewEvent[]): Promise<void> {
  if (events.length === 0) return;
  await batch(db, events.slice(0, 20).map((event) => eventStatement(db, investigationId, event)));
}

export function listEvents(db: D1Like, investigationId: string): Promise<InvestigationEventRow[]> {
  return all<InvestigationEventRow>(
    db,
    `SELECT * FROM investigation_events WHERE investigation_id = ? ORDER BY seq`,
    investigationId,
  );
}

// ---------------------------------------------------------------------------
// Enqueue and claim
// ---------------------------------------------------------------------------

/**
 * Creates the investigation for an exception content fingerprint, if it does not
 * already exist. The unique key (exception_id, fingerprint) is what prevents repeated
 * inference on unchanged inputs: a second call for identical inputs is a no-op that
 * returns the existing row.
 */
export async function enqueueInvestigation(
  db: D1Like,
  input: {
    id: string;
    merchantId: string;
    exceptionId: string;
    paymentId: string;
    trigger: "exception_new" | "exception_changed" | "operator";
    fingerprint: string;
    now: string;
  },
): Promise<{ created: boolean; row: InvestigationRow }> {
  const results = await batch(db, [
    db
      .prepare(
        `INSERT INTO investigations (id, merchant_id, exception_id, payment_id, trigger, state, attempts, fingerprint,
           turns_used, tool_calls_used, price_calls_used, cost_micros, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'queued', 0, ?, 0, 0, 0, 0, ?, ?)
         ON CONFLICT(exception_id, fingerprint) DO NOTHING`,
      )
      .bind(
        input.id,
        input.merchantId,
        input.exceptionId,
        input.paymentId,
        input.trigger,
        input.fingerprint,
        input.now,
        input.now,
      ),
  ]);
  const created = (results[0]?.meta.changes ?? 0) > 0;
  const row = await first<InvestigationRow>(
    db,
    `SELECT * FROM investigations WHERE exception_id = ? AND fingerprint = ?`,
    input.exceptionId,
    input.fingerprint,
  );
  if (!row) throw new Error("investigation row missing after enqueue");
  if (created) {
    await appendEvents(db, row.id, [
      {
        id: `ev:${row.id}:enqueued`,
        at: input.now,
        type: "investigation.enqueued",
        summary:
          input.trigger === "exception_changed"
            ? "Exception changed materially: a new investigation was created."
            : "Exception discovered: investigation queued.",
        detail: {
          exceptionId: input.exceptionId,
          paymentId: input.paymentId,
          fingerprint: input.fingerprint,
          trigger: input.trigger,
        },
      },
    ]);
  }
  return { created, row };
}

/** Investigations a worker could take right now. */
export function listClaimable(
  db: D1Like,
  merchantId: string,
  nowSeconds: number,
  limit = 5,
  maxAttempts = 3,
): Promise<InvestigationRow[]> {
  return all<InvestigationRow>(
    db,
    `SELECT * FROM investigations
      WHERE merchant_id = ?
        AND state IN ('queued','deferred')
        AND attempts < ?
        AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
      ORDER BY created_at ASC LIMIT ?`,
    merchantId,
    maxAttempts,
    nowSeconds,
    limit,
  );
}

/**
 * Claims one investigation for this worker.
 *
 * One statement decides the race: the row is only updated if it is still claimable
 * (queued, retry-due deferred, or an abandoned claim whose lease has expired), still has
 * attempts left, and no live lease exists. A losing worker gets `claimed: false` and
 * moves on instead of retrying.
 */
export async function claimInvestigation(
  db: D1Like,
  input: {
    investigationId: string;
    holder: string;
    nowSeconds: number;
    leaseSeconds: number;
    maxAttempts: number;
    now: string;
  },
): Promise<{ claimed: boolean; row: InvestigationRow | null }> {
  const result = await run(
    db,
    `UPDATE investigations
        SET state = 'claimed', lease_holder = ?, lease_expires_at = ?, attempts = attempts + 1,
            error = NULL, updated_at = ?
      WHERE id = ?
        AND (state IN ('queued','deferred') OR state IN ('claimed','investigating'))
        AND attempts < ?
        AND (lease_expires_at IS NULL OR lease_expires_at <= ?)`,
    input.holder,
    input.nowSeconds + input.leaseSeconds,
    input.now,
    input.investigationId,
    input.maxAttempts,
    input.nowSeconds,
  );
  const claimed = (result.meta.changes ?? 0) > 0;
  const row = await getInvestigation(db, input.investigationId);
  return { claimed, row };
}

export function getInvestigation(db: D1Like, investigationId: string): Promise<InvestigationRow | null> {
  return first<InvestigationRow>(db, `SELECT * FROM investigations WHERE id = ?`, investigationId);
}

export function listInvestigations(db: D1Like, merchantId: string, limit = 50): Promise<InvestigationRow[]> {
  return all<InvestigationRow>(
    db,
    `SELECT * FROM investigations WHERE merchant_id = ?
      ORDER BY CASE state WHEN 'awaiting_approval' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, created_at DESC
      LIMIT ?`,
    merchantId,
    limit,
  );
}

// ---------------------------------------------------------------------------
// State transitions
// ---------------------------------------------------------------------------

export interface TransitionPatch {
  readonly turnsUsed?: number;
  readonly toolCallsUsed?: number;
  readonly priceCallsUsed?: number;
  readonly costMicros?: number;
  readonly contextJson?: string;
  readonly disposition?: string | null;
  readonly deferReason?: string | null;
  readonly error?: string | null;
  readonly model?: string;
  readonly provider?: string;
  /** Unix seconds at which a deferred investigation becomes claimable again. */
  readonly retryAtSeconds?: number;
}

/**
 * Moves an investigation between states, guarded by (expected state, lease holder).
 *
 * The guard is the whole point: a worker that lost its lease, or a worker acting on a
 * stale view of the state, updates nothing and learns `false`. Terminal transitions
 * and deferrals release the lease so recovery does not wait for expiry.
 */
export async function transitionInvestigation(
  db: D1Like,
  input: {
    investigationId: string;
    from: InvestigationState;
    to: InvestigationState;
    holder: string;
    now: string;
    patch?: TransitionPatch;
  },
): Promise<boolean> {
  // Illegal transitions are a programming error: fail loudly before touching SQL.
  assertTransition(input.from, input.to);
  const patch = input.patch ?? {};
  const releasesLease = input.to === "deferred" || input.to === "resolved" || input.to === "failed" || input.to === "budget_exhausted";
  const finishedAt = input.to === "resolved" || input.to === "failed" || input.to === "budget_exhausted" ? input.now : null;
  const leaseExpiresAt = input.to === "deferred" ? (patch.retryAtSeconds ?? null) : null;

  const result = await run(
    db,
    `UPDATE investigations SET
       state = ?,
       turns_used = COALESCE(?, turns_used),
       tool_calls_used = COALESCE(?, tool_calls_used),
       price_calls_used = COALESCE(?, price_calls_used),
       cost_micros = COALESCE(?, cost_micros),
       context_json = COALESCE(?, context_json),
       disposition = COALESCE(?, disposition),
       defer_reason = ?,
       error = ?,
       model = COALESCE(?, model),
       provider = COALESCE(?, provider),
       lease_holder = CASE WHEN ? = 1 THEN NULL ELSE lease_holder END,
       lease_expires_at = CASE WHEN ? = 1 THEN ? ELSE lease_expires_at END,
       finished_at = CASE WHEN ? = 1 THEN ? ELSE finished_at END,
       updated_at = ?
     WHERE id = ? AND state = ? AND lease_holder = ?`,
    input.to,
    patch.turnsUsed ?? null,
    patch.toolCallsUsed ?? null,
    patch.priceCallsUsed ?? null,
    patch.costMicros ?? null,
    patch.contextJson ?? null,
    patch.disposition === undefined ? null : patch.disposition,
    patch.deferReason ?? null,
    patch.error ?? null,
    patch.model ?? null,
    patch.provider ?? null,
    releasesLease ? 1 : 0,
    releasesLease ? 1 : 0,
    leaseExpiresAt,
    finishedAt === null ? 0 : 1,
    finishedAt,
    input.now,
    input.investigationId,
    input.from,
    input.holder,
  );
  return (result.meta.changes ?? 0) > 0;
}

/**
 * Persists progress counters mid-investigation without changing state. Lease-guarded,
 * so a superseded worker cannot overwrite the new holder's counters. This is what
 * makes an execution resumable: the budget already consumed survives a restart.
 */
export async function updateProgress(
  db: D1Like,
  input: {
    investigationId: string;
    holder: string;
    turnsUsed: number;
    toolCallsUsed: number;
    priceCallsUsed: number;
    costMicros: number;
    contextJson: string;
    now: string;
  },
): Promise<boolean> {
  const result = await run(
    db,
    `UPDATE investigations SET turns_used = ?, tool_calls_used = ?, price_calls_used = ?, cost_micros = ?,
       context_json = ?, lease_expires_at = lease_expires_at, updated_at = ?
     WHERE id = ? AND lease_holder = ?`,
    input.turnsUsed,
    input.toolCallsUsed,
    input.priceCallsUsed,
    input.costMicros,
    input.contextJson,
    input.now,
    input.investigationId,
    input.holder,
  );
  return (result.meta.changes ?? 0) > 0;
}

/**
 * Returns investigations whose lease expired to the queue. The attempt counter was
 * already incremented at claim time, so a repeatedly dying worker cannot loop forever.
 */
export async function reapExpiredInvestigations(
  db: D1Like,
  nowSeconds: number,
  now: string,
): Promise<{ requeued: string[]; exhausted: string[] }> {
  const stale = await all<InvestigationRow>(
    db,
    `SELECT * FROM investigations
      WHERE state IN ('claimed','investigating')
        AND lease_expires_at IS NOT NULL AND lease_expires_at < ?`,
    nowSeconds,
  );
  const requeued: string[] = [];
  const exhausted: string[] = [];
  for (const row of stale) {
    const attemptsLeft = row.attempts < 3;
    await run(
      db,
      `UPDATE investigations SET state = ?, lease_holder = NULL, lease_expires_at = NULL,
         defer_reason = 'lease_expired', error = 'worker lease expired before completion', updated_at = ?
       WHERE id = ? AND state IN ('claimed','investigating')`,
      attemptsLeft ? "deferred" : "failed",
      now,
      row.id,
    );
    await appendEvents(db, row.id, [
      {
        id: `ev:${row.id}:lease-expired:${row.attempts}`,
        at: now,
        type: attemptsLeft ? "investigation.requeued" : "investigation.failed",
        summary: attemptsLeft
          ? "The previous investigator stopped without finishing; the case was returned to the queue."
          : "The previous investigator stopped without finishing and no attempts remain.",
        detail: { attempts: row.attempts, reason: "lease_expired" },
      },
    ]);
    (attemptsLeft ? requeued : exhausted).push(row.id);
  }
  return { requeued, exhausted };
}

// ---------------------------------------------------------------------------
// Evidence, findings, proposals and usage
// ---------------------------------------------------------------------------

/** Records evidence the agent actually looked at. Insert-only, digest included. */
export async function recordInvestigationEvidence(
  db: D1Like,
  input: {
    investigationId: string;
    id: string;
    at: string;
    kind: string;
    sourceRef: string;
    endpoint: string | null;
    asOfUnix: number | null;
    payloadJson: string;
    payloadSha256: string;
  },
): Promise<void> {
  await batch(db, [
    db
      .prepare(
        `INSERT INTO investigation_evidence (id, investigation_id, at, kind, source_ref, endpoint, as_of_unix, payload_json, payload_sha256)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(investigation_id, id) DO NOTHING`,
      )
      .bind(
        input.id,
        input.investigationId,
        input.at,
        input.kind,
        input.sourceRef,
        input.endpoint,
        input.asOfUnix,
        input.payloadJson,
        input.payloadSha256,
      ),
  ]);
}

export function listInvestigationEvidence(db: D1Like, investigationId: string): Promise<InvestigationEvidenceRow[]> {
  return all<InvestigationEvidenceRow>(
    db,
    `SELECT * FROM investigation_evidence WHERE investigation_id = ? ORDER BY at, id`,
    investigationId,
  );
}

/** One validated finding per investigation, immutable once written. */
export async function saveFinding(
  db: D1Like,
  input: {
    investigationId: string;
    schemaVersion: string;
    payloadJson: string;
    disposition: string;
    requiresApproval: boolean;
    model: string;
    provider: string;
    at: string;
  },
): Promise<void> {
  await batch(db, [
    db
      .prepare(
        `INSERT INTO findings (investigation_id, schema_version, payload_json, disposition, requires_approval, model, provider, validated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(investigation_id) DO NOTHING`,
      )
      .bind(
        input.investigationId,
        input.schemaVersion,
        input.payloadJson,
        input.disposition,
        input.requiresApproval ? 1 : 0,
        input.model,
        input.provider,
        input.at,
      ),
  ]);
}

export function getFinding(db: D1Like, investigationId: string): Promise<FindingRow | null> {
  return first<FindingRow>(db, `SELECT * FROM findings WHERE investigation_id = ?`, investigationId);
}

export async function createProposal(
  db: D1Like,
  input: {
    id: string;
    investigationId: string;
    merchantId: string;
    paymentId: string;
    invoiceId: string | null;
    kind: string;
    amountCents: number;
    toleranceCents: number;
    policyId: string;
    gateJson: string;
    basisJson: string;
    rationale: string;
    evidenceRefs: readonly string[];
    at: string;
    /** Defaults to awaiting_approval. Set when the gate already decided the outcome. */
    state?: "awaiting_approval" | "refused_by_policy" | "approved";
    /** When present, an immutable decision row is written in the same transaction. */
    decision?: {
      readonly decidedBy: string;
      readonly decision: "approved" | "rejected" | "refused_by_policy";
      readonly note: string | null;
      readonly allocationId: string | null;
      readonly journalId: string | null;
    } | null;
  },
): Promise<void> {
  const state = input.state ?? "awaiting_approval";
  const statements = [
    db
      .prepare(
        `INSERT INTO proposals (id, investigation_id, merchant_id, payment_id, invoice_id, kind, amount_cents,
           tolerance_cents, policy_id, state, gate_json, basis_json, rationale, evidence_refs_json, created_at,
           decided_at, decided_by, decision_note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(investigation_id) DO NOTHING`,
      )
      .bind(
        input.id,
        input.investigationId,
        input.merchantId,
        input.paymentId,
        input.invoiceId,
        input.kind,
        input.amountCents,
        input.toleranceCents,
        input.policyId,
        state,
        input.gateJson,
        input.basisJson,
        input.rationale.slice(0, 900),
        JSON.stringify(input.evidenceRefs),
        input.at,
        input.decision ? input.at : null,
        input.decision?.decidedBy ?? null,
        input.decision?.note ?? null,
      ),
  ];
  if (input.decision) {
    statements.push(
      db
        .prepare(
          `INSERT INTO proposal_decisions (id, proposal_id, investigation_id, decision, decided_by, note, policy_id,
             gate_json, allocation_id, journal_id, at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO NOTHING`,
        )
        .bind(
          `pd:${input.id}:${input.decision.decision}`,
          input.id,
          input.investigationId,
          input.decision.decision,
          input.decision.decidedBy,
          input.decision.note,
          input.policyId,
          input.gateJson,
          input.decision.allocationId,
          input.decision.journalId,
          input.at,
        ),
    );
  }
  await batch(db, statements);
}

export function getProposal(db: D1Like, proposalId: string): Promise<ProposalRow | null> {
  return first<ProposalRow>(db, `SELECT * FROM proposals WHERE id = ?`, proposalId);
}

export function getProposalForInvestigation(db: D1Like, investigationId: string): Promise<ProposalRow | null> {
  return first<ProposalRow>(db, `SELECT * FROM proposals WHERE investigation_id = ?`, investigationId);
}

export function listPendingProposals(db: D1Like, merchantId: string): Promise<ProposalRow[]> {
  return all<ProposalRow>(
    db,
    `SELECT * FROM proposals WHERE merchant_id = ? AND state = 'awaiting_approval' ORDER BY created_at`,
    merchantId,
  );
}

export async function recordModelUsage(
  db: D1Like,
  input: {
    at: string;
    investigationId: string | null;
    provider: string;
    model: string;
    turn: number;
    promptTokens: number | null;
    completionTokens: number | null;
    latencyMs: number;
    costMicros: number;
    costReported: boolean;
    ok: boolean;
    error: string | null;
  },
): Promise<void> {
  await batch(db, [
    db
      .prepare(
        `INSERT INTO model_usage (at, investigation_id, provider, model, turn, prompt_tokens, completion_tokens,
           latency_ms, cost_micros, cost_reported, ok, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.at,
        input.investigationId,
        input.provider,
        input.model,
        input.turn,
        input.promptTokens,
        input.completionTokens,
        input.latencyMs,
        input.costMicros,
        input.costReported ? 1 : 0,
        input.ok ? 1 : 0,
        input.error,
      ),
  ]);
}

/**
 * Total **real** inference spend recorded so far, in USD micro-units.
 *
 * Rows from the `scripted` provider are excluded on purpose: a scripted model costs nothing,
 * and letting its simulated cost count against the aggregate cap would either block real
 * investigations or, worse, make the spend meter meaningless. The cap must only ever measure
 * money that could actually be spent.
 */
export async function totalInferenceSpendMicros(db: D1Like): Promise<number> {
  const row = await first<{ total: number | null }>(
    db,
    `SELECT COALESCE(SUM(cost_micros),0) AS total FROM model_usage WHERE provider != 'scripted'`,
  );
  return row?.total ?? 0;
}

export async function inferenceUsageRollup(db: D1Like): Promise<{
  calls: number;
  failures: number;
  turns: number;
  promptTokens: number;
  completionTokens: number;
  /** Real, potentially-charged spend only (scripted rows excluded). */
  costMicros: number;
  reportedCalls: number;
  averageLatencyMs: number;
  /** Scripted harness rows, reported separately so simulated cost is never mistaken for spend. */
  scriptedCalls: number;
  scriptedCostMicros: number;
}> {
  const row = await first<{
    calls: number;
    failures: number;
    turns: number;
    prompt: number | null;
    completion: number | null;
    cost: number | null;
    reported: number | null;
    latency: number | null;
    scripted: number | null;
    scripted_cost: number | null;
  }>(
    db,
    `SELECT COUNT(*) AS calls,
            COALESCE(SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END),0) AS failures,
            COUNT(DISTINCT investigation_id) AS turns,
            COALESCE(SUM(prompt_tokens),0) AS prompt,
            COALESCE(SUM(completion_tokens),0) AS completion,
            COALESCE(SUM(CASE WHEN provider != 'scripted' THEN cost_micros ELSE 0 END),0) AS cost,
            COALESCE(SUM(CASE WHEN provider != 'scripted' THEN cost_reported ELSE 0 END),0) AS reported,
            CAST(COALESCE(AVG(latency_ms),0) AS INTEGER) AS latency,
            COALESCE(SUM(CASE WHEN provider = 'scripted' THEN 1 ELSE 0 END),0) AS scripted,
            COALESCE(SUM(CASE WHEN provider = 'scripted' THEN cost_micros ELSE 0 END),0) AS scripted_cost
       FROM model_usage`,
  );
  return {
    calls: row?.calls ?? 0,
    failures: row?.failures ?? 0,
    turns: row?.turns ?? 0,
    promptTokens: row?.prompt ?? 0,
    completionTokens: row?.completion ?? 0,
    costMicros: row?.cost ?? 0,
    reportedCalls: row?.reported ?? 0,
    averageLatencyMs: row?.latency ?? 0,
    scriptedCalls: row?.scripted ?? 0,
    scriptedCostMicros: row?.scripted_cost ?? 0,
  };
}
