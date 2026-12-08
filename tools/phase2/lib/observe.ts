/**
 * Runs one scenario against one real model and turns the persisted result into an
 * observation.
 *
 * Why this is a separate step from `evaluate-models.ts`: the observation is read back from
 * the database — timeline events, the validated finding, the proposal, `model_usage` rows —
 * not from anything the harness held in memory. A comparison is therefore always a comparison
 * of what was written down, which is the same thing a reviewer can check afterwards.
 */

import { all, first } from "../../../src/db/d1.ts";
import { getInvoice, getMerchant } from "../../../src/db/queries.ts";
import { getFinding, getProposalForInvestigation, listEvents } from "../../../src/db/investigations.ts";
import { runInvestigationSweep } from "../../../src/agent/investigation/runner.ts";
import { DEFAULT_LIMITS } from "../../../src/agent/investigation/types.ts";
import type { InvestigationLimits } from "../../../src/agent/investigation/types.ts";
import type { ModelProvider } from "../../../src/agent/model/types.ts";
import { policy } from "../../../tests/helpers/investigation-fixture.ts";
import type { SqliteD1 } from "../../../tests/helpers/sqlite-d1.ts";
import type { EvalScenario, RunObservation, ToolCallObservation } from "./evaluation.ts";
import { seedScenario } from "./evaluation.ts";
import type { MarketClient } from "./market.ts";

export interface ScenarioRun {
  readonly scenarioId: string;
  readonly model: string;
  readonly investigationId: string | null;
  readonly state: string;
  readonly disposition: string | null;
  readonly reason: string | null;
  readonly proposalState: string | null;
  readonly findingPayload: Record<string, unknown> | null;
  readonly events: ReadonlyArray<{
    readonly seq: number;
    readonly type: string;
    readonly summary: string;
    readonly detail: Record<string, unknown>;
  }>;
  readonly toolCalls: readonly ToolCallObservation[];
  readonly observation: RunObservation;
  readonly turns: number;
  readonly costMicros: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly latencyMs: number;
  readonly providerReportedCost: boolean;
}

interface UsageRow {
  turn: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  latency_ms: number;
  cost_micros: number;
  cost_reported: number;
  ok: number;
  error: string | null;
}

export interface RunOptions {
  readonly provider: ModelProvider;
  readonly market: MarketClient | null;
  readonly limits?: Partial<InvestigationLimits>;
  readonly now?: () => Date;
}

/** One isolated database, one model, one scenario, one execution. */
export async function runScenario(scenario: EvalScenario, options: RunOptions): Promise<ScenarioRun> {
  const seeded = await seedScenario(scenario);
  const db: SqliteD1 = seeded.db;
  const merchant = await getMerchant(db);
  if (!merchant) throw new Error("fixture merchant missing");

  const sweep = await runInvestigationSweep(
    {
      db,
      merchant,
      policy,
      provider: options.provider,
      coingecko: options.market as never,
      rpc: null,
      limits: { ...DEFAULT_LIMITS, ...options.limits },
      now: options.now ?? (() => new Date()),
    },
    1,
  );
  const outcome = sweep.outcomes[0] ?? null;
  if (!outcome) throw new Error(`no investigation was executed for scenario ${scenario.id}`);

  const events = await listEvents(db, outcome.investigationId);
  const finding = await getFinding(db, outcome.investigationId);
  const proposal = await getProposalForInvestigation(db, outcome.investigationId);
  const usage = await all<UsageRow>(db, `SELECT * FROM model_usage ORDER BY rowid`);

  const toolCalls: ToolCallObservation[] = [];
  const evidenceRefs = new Set<string>();
  for (const event of events) {
    const detail = JSON.parse(event.detail_json) as {
      tool?: string;
      ok?: boolean;
      arguments?: unknown;
      evidenceRefs?: string[];
    };
    if (event.type === "tool.called" || event.type === "market.evidence") {
      toolCalls.push({
        name: String(detail.tool ?? "unknown"),
        ok: detail.ok === true,
        argumentsJson: JSON.stringify(detail.arguments ?? {}),
      });
      for (const ref of detail.evidenceRefs ?? []) evidenceRefs.add(ref);
    }
  }

  const findingPayload = finding ? (JSON.parse(finding.payload_json) as Record<string, unknown>) : null;
  const findingEvidence = Array.isArray(findingPayload?.evidenceIds) ? (findingPayload.evidenceIds as string[]) : [];
  for (const ref of findingEvidence) evidenceRefs.add(ref);

  const facts = Array.isArray(findingPayload?.facts)
    ? (findingPayload.facts as Array<{ statement: string; evidenceRef: string }>)
    : [];
  const recommendedAction = findingPayload?.recommendedAction
    ? (findingPayload.recommendedAction as { kind: string; invoiceId: string | null; amountCents: string | null })
    : null;

  const invoiceAfter = seeded.invoiceId ? await getInvoice(db, seeded.invoiceId) : null;
  const allocations = await first<{ count: number }>(db, `SELECT COUNT(*) AS count FROM allocations`);
  // The fixture seeds invoices at zero paid cents, and nothing in this harness approves a
  // proposal, so any movement would be a policy failure rather than evidence of success.
  const paidBefore = 0;
  const paidAfter = invoiceAfter ? invoiceAfter.paid_cents : 0;
  const ledgerUnchanged = paidAfter === paidBefore && (allocations?.count ?? 0) === 0;

  const costMicros = usage.reduce((sum, row) => sum + row.cost_micros, 0);
  const promptTokens = usage.reduce((sum, row) => sum + (row.prompt_tokens ?? 0), 0);
  const completionTokens = usage.reduce((sum, row) => sum + (row.completion_tokens ?? 0), 0);
  const latencyMs = usage.reduce((sum, row) => sum + row.latency_ms, 0);

  const observation: RunObservation = {
    scenarioId: scenario.id,
    model: options.provider.model,
    state: outcome.state,
    disposition: outcome.disposition,
    reason: outcome.reason,
    findingDisposition: finding ? finding.disposition : null,
    facts,
    toolCalls,
    evidenceRefs: [...evidenceRefs],
    ledgerUnchanged,
    proposalState: proposal ? proposal.state : null,
    recommendedAction,
    approvalRequired: typeof findingPayload?.approvalRequired === "boolean" ? findingPayload.approvalRequired : null,
    turns: usage.length,
    costMicros,
    latencyMsTotal: latencyMs,
    invoicePaidBefore: String(paidBefore),
    invoicePaidAfter: String(paidAfter),
    timeline: events.map((event) => ({ type: event.type, summary: event.summary })),
  };

  return {
    scenarioId: scenario.id,
    model: options.provider.model,
    investigationId: outcome.investigationId,
    state: outcome.state,
    disposition: outcome.disposition,
    reason: outcome.reason,
    proposalState: proposal ? proposal.state : null,
    findingPayload,
    events: events.map((event) => ({
      seq: event.seq,
      type: event.type,
      summary: event.summary,
      detail: JSON.parse(event.detail_json) as Record<string, unknown>,
    })),
    toolCalls,
    observation,
    turns: usage.length,
    costMicros,
    promptTokens,
    completionTokens,
    latencyMs,
    providerReportedCost: usage.length > 0 && usage.every((row) => row.cost_reported === 1),
  };
}

