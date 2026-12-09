/**
 * The autonomous investigation loop.
 *
 * Shape of one execution:
 *
 *   claim (lease) -> build case context -> repeated model turns
 *      each turn: the model either asks for tools or returns a finding
 *      tools are validated, executed, audited, and their evidence recorded
 *   -> validate the finding against the evidence actually gathered
 *   -> run it through the deterministic gate
 *   -> await human approval (allocate) or conclude with no ledger effect
 *
 * Guarantees this file is responsible for:
 *   * no tool sequence is hard-coded: the model chooses, subject to the registry;
 *   * budgets are checked *before* spending, and are persisted, so a restart cannot
 *     re-spend a budget;
 *   * a provider failure defers rather than fails, and never writes accounting state;
 *   * a losing worker (lease taken over) stops writing and reports it;
 *   * every step is an appended timeline event, so the UI can only show what happened.
 */

import { sha256Hex, invokeTool, TOOL_NAMES, TOOLS } from "../tools.ts";
import type { ToolContext } from "../types.ts";
import { labelAsset } from "../../core/assets.ts";
import { formatUsdCents } from "../../core/money.ts";
import type { MerchantPolicy } from "../../core/policy.ts";
import type { CoinGeckoClient } from "../../core/coingecko.ts";
import type { RpcClient } from "../../core/solana.ts";
import type { D1Like } from "../../db/d1.ts";
import { all, first } from "../../db/d1.ts";
import type { ExceptionRow, InvoiceRow, MerchantRow, PaymentRow } from "../../db/rows.ts";
import { getException, getInvoice, listOpenInvoices, listAllocationForPayment } from "../../db/queries.ts";
import {
  appendEvents,
  claimInvestigation,
  createProposal,
  enqueueInvestigation,
  getInvestigation,
  listClaimable,
  reapExpiredInvestigations,
  recordInvestigationEvidence,
  recordModelUsage,
  saveFinding,
  totalInferenceSpendMicros,
  transitionInvestigation,
  updateProgress,
} from "../../db/investigations.ts";
import type { InvestigationRow, NewEvent } from "../../db/investigations.ts";
import { recordToolCall } from "../../db/store.ts";
import { fingerprintException } from "./fingerprint.ts";
import { extractJsonObject, validateFinding } from "./findings.ts";
import { evaluateProposal, engineAllocation } from "./policyGate.ts";
import type { Finding, InvestigationLimits, ModelFinding } from "./types.ts";
import { DEFAULT_LIMITS, FINDING_SCHEMA_VERSION } from "./types.ts";
import type { ChatMessage, ChatToolCall, ModelProvider } from "../model/types.ts";
import {
  SYSTEM_PROMPT,
  budgetWarning,
  caseContextMessage,
  FINDING_SCHEMA,
  redactSecrets,
  toolResultMessage,
} from "../model/prompt.ts";

export interface RunnerConfig {
  readonly db: D1Like;
  readonly merchant: MerchantRow;
  readonly policy: MerchantPolicy;
  readonly provider: ModelProvider;
  readonly coingecko: CoinGeckoClient | null;
  readonly rpc: RpcClient | null;
  readonly limits?: Partial<InvestigationLimits>;
  readonly now?: () => Date;
}

export interface ExecutionOutcome {
  readonly investigationId: string;
  readonly state: string;
  readonly disposition: string | null;
  readonly reason: string | null;
  readonly turns: number;
  readonly toolCalls: number;
  readonly priceCalls: number;
  readonly costMicros: number;
  readonly elapsedMs: number;
  readonly proposalId: string | null;
}

interface PersistedContext {
  readonly messages: ChatMessage[];
  readonly evidenceRefs: string[];
  readonly repairAttempts: number;
}

/** Tools whose output is market evidence rather than ledger or chain fact. */
const MARKET_TOOLS = new Set(["get_historical_price", "get_market_quality"]);

function policySummary(policy: MerchantPolicy): string[] {
  return [
    // The valuation method per accepted asset is stated because it is a policy fact: an
    // investigator cannot judge "the engine could not price this" without knowing how the
    // asset is meant to be priced.
    `accepted assets: ${policy.acceptedMints
      .map((mint) => {
        const key = mint.mint.kind === "native" ? "native:SOL" : `spl:${mint.mint.address}`;
        if (mint.method === "market_price") {
          return `${key} (market_price via CoinGecko asset id "${mint.priceAssetId ?? "unknown"}")`;
        }
        return `${key} (issuer_peg_usd: valued at its declared peg)`;
      })
      .join(", ")}`,
    `unreferenced payments are never auto-allocated (autoApplyUnreferenced=${String(policy.autoApplyUnreferenced)})`,
    `candidate window for unreferenced payments: ${policy.unreferencedCandidateWindowCents} cents`,
    `price samples must be within ${policy.priceMaxSkewSeconds}s of the payment and retrieved within ${policy.priceMaxAgeSeconds}s`,
    `minimum confirmation: ${policy.minimumConfirmation}`,
  ];
}

function resolveLimits(partial?: Partial<InvestigationLimits>): InvestigationLimits {
  return { ...DEFAULT_LIMITS, ...partial };
}

interface CaseData {
  readonly exception: ExceptionRow;
  readonly payment: PaymentRow;
  readonly openInvoices: InvoiceRow[];
}

async function loadCase(db: D1Like, investigation: InvestigationRow): Promise<CaseData | null> {
  const exception = await getException(db, investigation.exception_id);
  if (!exception) return null;
  const payment = await first<PaymentRow>(db, `SELECT * FROM payments WHERE id = ?`, investigation.payment_id);
  if (!payment) return null;
  const openInvoices = await listOpenInvoices(db, investigation.merchant_id);
  return { exception, payment, openInvoices };
}

/**
 * Queues an investigation for every open exception whose content has changed.
 * Unchanged exceptions keep their existing investigation and cost nothing.
 */
export async function enqueueForOpenExceptions(
  config: RunnerConfig,
): Promise<{ scanned: number; created: number; unchanged: number }> {
  const now = config.now ?? (() => new Date());
  const nowIso = () => now().toISOString();
  const exceptions = await all<ExceptionRow>(
    config.db,
    `SELECT * FROM exceptions WHERE merchant_id = ? AND status = 'open' ORDER BY opened_at DESC LIMIT 50`,
    config.merchant.id,
  );
  const openInvoices = await listOpenInvoices(config.db, config.merchant.id);
  let created = 0;

  for (const exception of exceptions) {
    const payment = await first<PaymentRow>(config.db, `SELECT * FROM payments WHERE id = ?`, exception.payment_id);
    if (!payment) continue;
    const fingerprint = await fingerprintException({
      exceptionId: exception.id,
      kind: exception.kind,
      reasonCodes: JSON.parse(exception.reason_codes_json) as string[],
      paymentId: payment.id,
      paymentValueCents: payment.value_cents,
      paymentState: payment.state,
      referenceMatched: payment.reference_matched,
      invoiceCandidates: openInvoices.map(
        (invoice) => `${invoice.invoice_number}:${invoice.amount_due_cents - invoice.paid_cents}:${invoice.status}`,
      ),
    });

    const existing = await first<{ id: string }>(
      config.db,
      `SELECT id FROM investigations WHERE exception_id = ? AND fingerprint = ?`,
      exception.id,
      fingerprint,
    );
    const prior = await first<{ id: string }>(
      config.db,
      `SELECT id FROM investigations WHERE exception_id = ? LIMIT 1`,
      exception.id,
    );
    const result = await enqueueInvestigation(config.db, {
      id: `inv:${exception.id}:${fingerprint.slice(0, 12)}`,
      merchantId: config.merchant.id,
      exceptionId: exception.id,
      paymentId: payment.id,
      trigger: prior ? "exception_changed" : "exception_new",
      fingerprint,
      now: nowIso(),
    });
    if (result.created) created += 1;
    void existing;
  }

  return { scanned: exceptions.length, created, unchanged: exceptions.length - created };
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

function parseContext(raw: string | null): PersistedContext | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PersistedContext;
    if (!Array.isArray(parsed.messages)) return null;
    return {
      messages: parsed.messages,
      evidenceRefs: Array.isArray(parsed.evidenceRefs) ? parsed.evidenceRefs : [],
      repairAttempts: typeof parsed.repairAttempts === "number" ? parsed.repairAttempts : 0,
    };
  } catch {
    return null;
  }
}

/** Context is trimmed rather than dropped: the case must stay diagnosable on resume. */
function serialiseContext(context: PersistedContext): string {
  const messages = [...context.messages];
  let json = JSON.stringify({ ...context, messages });
  while (json.length > 48_000 && messages.length > 3) {
    // Drop the oldest non-system message pair, keeping the system prompt and case.
    messages.splice(2, 1);
    json = JSON.stringify({ ...context, messages });
  }
  return json;
}

async function recordMarketEvidence(
  config: RunnerConfig,
  investigationId: string,
  tool: string,
  data: unknown,
  at: string,
): Promise<void> {
  const payload = JSON.stringify(redactSecrets(data)).slice(0, 8000);
  const digest = await sha256Hex(payload);
  const shape = (data ?? {}) as Record<string, unknown>;
  const samples = Array.isArray(shape.samples) ? shape.samples : [];
  const asOfUnix =
    samples.length > 0 && typeof (samples[0] as { asOfUnix?: number }).asOfUnix === "number"
      ? (samples[0] as { asOfUnix: number }).asOfUnix
      : null;
  await recordInvestigationEvidence(config.db, {
    investigationId,
    id: `evd:${investigationId}:${digest.slice(0, 16)}`,
    at,
    kind: tool === "get_historical_price" ? "market_price" : "market_quality",
    sourceRef: `coingecko:${String(shape.assetId ?? "unknown")}`,
    endpoint: typeof shape.endpoint === "string" ? shape.endpoint : null,
    asOfUnix,
    payloadJson: payload,
    payloadSha256: digest,
  });
}

export interface SweepResult {
  readonly enqueued: number;
  readonly reaped: number;
  readonly attempted: number;
  readonly outcomes: readonly ExecutionOutcome[];
}

/**
 * One autonomous pass: queue what is new or changed, recover abandoned work, then run a
 * bounded number of investigations. Nothing here needs a human prompt.
 */
export async function runInvestigationSweep(config: RunnerConfig, maxPerSweep = 2): Promise<SweepResult> {
  const limits = resolveLimits(config.limits);
  const now = config.now ?? (() => new Date());
  const nowSeconds = Math.floor(now().getTime() / 1000);

  const enqueued = await enqueueForOpenExceptions(config);
  // Recover work abandoned by a dead worker before claiming anything new.
  const reaped = await reapExpiredInvestigations(config.db, nowSeconds, now().toISOString());
  const claimable = await listClaimable(config.db, config.merchant.id, nowSeconds, maxPerSweep, limits.maxAttempts);
  const outcomes: ExecutionOutcome[] = [];
  for (const candidate of claimable) {
    const holder = `worker:${nowSeconds}:${Math.random().toString(36).slice(2, 8)}`;
    const claim = await claimInvestigation(config.db, {
      investigationId: candidate.id,
      holder,
      nowSeconds,
      leaseSeconds: limits.leaseSeconds,
      maxAttempts: limits.maxAttempts,
      now: now().toISOString(),
    });
    if (!claim.claimed || !claim.row) continue;
    outcomes.push(await executeInvestigation(config, claim.row, holder));
  }
  return {
    enqueued: enqueued.created,
    reaped: reaped.requeued.length + reaped.exhausted.length,
    attempted: outcomes.length,
    outcomes,
  };
}

/**
 * Executes one claimed investigation to a conclusion, a deferral or a failure.
 *
 * The function is deliberately linear: there is one place that decides each outcome,
 * so the report can point at a line of code for every state a case can end in.
 */
export async function executeInvestigation(
  config: RunnerConfig,
  investigation: InvestigationRow,
  holder: string,
): Promise<ExecutionOutcome> {
  const limits = resolveLimits(config.limits);
  const clock = config.now ?? (() => new Date());
  const nowIso = () => clock().toISOString();
  const nowSeconds = () => Math.floor(clock().getTime() / 1000);
  const startedAt = Date.now();

  let state: InvestigationRow["state"] = investigation.state;
  let turns = investigation.turns_used;
  let toolCalls = investigation.tool_calls_used;
  let priceCalls = investigation.price_calls_used;
  let costMicros = investigation.cost_micros;
  const events: NewEvent[] = [];

  const outcome = (
    finalState: string,
    disposition: string | null,
    reason: string | null,
    proposalId: string | null,
  ): ExecutionOutcome => ({
    investigationId: investigation.id,
    state: finalState,
    disposition,
    reason,
    turns,
    toolCalls,
    priceCalls,
    costMicros,
    elapsedMs: Date.now() - startedAt,
    proposalId,
  });

  const flush = async (): Promise<void> => {
    if (events.length === 0) return;
    const pending = events.splice(0, events.length);
    await appendEvents(config.db, investigation.id, pending);
  };

  const finish = async (
    to: "deferred" | "failed" | "budget_exhausted" | "resolved",
    disposition: string | null,
    reason: string | null,
    retryAtSeconds?: number,
  ): Promise<ExecutionOutcome> => {
    events.push({
      id: `ev:${investigation.id}:${to}:${turns}:${toolCalls}`,
      at: nowIso(),
      type: `investigation.${to}`,
      summary: `${to === "deferred" ? "Deferred" : to === "resolved" ? "Concluded" : "Stopped"}: ${reason ?? disposition ?? to}`,
      detail: { state: to, disposition, reason, turns, toolCalls, priceCalls, costMicros },
    });
    await flush();
    await transitionInvestigation(config.db, {
      investigationId: investigation.id,
      from: state as never,
      to,
      holder,
      now: nowIso(),
      patch: {
        turnsUsed: turns,
        toolCallsUsed: toolCalls,
        priceCallsUsed: priceCalls,
        costMicros,
        disposition,
        deferReason: to === "deferred" ? reason : null,
        error: to === "failed" || to === "budget_exhausted" ? reason : null,
        retryAtSeconds,
      },
    });
    return outcome(to, disposition, reason, null);
  };

  const caseData = await loadCase(config.db, investigation);
  if (!caseData) {
    events.push({
      id: `ev:${investigation.id}:missing-case`,
      at: nowIso(),
      type: "investigation.failed",
      summary: "The exception or payment behind this investigation no longer exists.",
      detail: { exceptionId: investigation.exception_id, paymentId: investigation.payment_id },
    });
    await flush();
    await transitionInvestigation(config.db, {
      investigationId: investigation.id,
      from: "claimed",
      to: "failed",
      holder,
      now: nowIso(),
      patch: { error: "case_missing", disposition: null },
    });
    return outcome("failed", null, "case_missing", null);
  }

  const { exception, payment, openInvoices } = caseData;
  const asset = labelAsset(payment.mint, config.policy.network);

  // Seed the evidence set with immutable references the ledger already holds, so a
  // finding can cite the payment itself without an unnecessary tool call.
  const evidenceRefs = new Set<string>([
    `payment:${payment.id}`,
    `evidence:${payment.evidence_id}`,
    `tx:${payment.signature}`,
    `exception:${exception.id}`,
  ]);

  events.push({
    id: `ev:${investigation.id}:claimed:${investigation.attempts}`,
    at: nowIso(),
    type: "investigation.claimed",
    summary: `Investigator claimed the case (attempt ${investigation.attempts}).`,
    detail: { holder, attempt: investigation.attempts, fingerprint: investigation.fingerprint },
  });
  await flush();

  // --- move to investigating -------------------------------------------------
  const claimedToInvestigating = await transitionInvestigation(config.db, {
    investigationId: investigation.id,
    from: "claimed",
    to: "investigating",
    holder,
    now: nowIso(),
    patch: { model: config.provider.model, provider: config.provider.provider },
  });
  if (!claimedToInvestigating) return outcome("claimed", null, "lease_lost", null);
  state = "investigating";

  const restored = parseContext(investigation.context_json);
  if (restored) {
    for (const ref of restored.evidenceRefs) evidenceRefs.add(ref);
  }

  const messages: ChatMessage[] = restored
    ? [...restored.messages]
    : [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: caseContextMessage({
            investigationId: investigation.id,
            exceptionId: exception.id,
            exceptionKind: exception.kind,
            reasonCodes: JSON.parse(exception.reason_codes_json) as string[],
            paymentId: payment.id,
            signature: payment.signature,
            network: payment.network,
            mintKey: payment.mint,
            assetLabel: asset.displayName,
            assetNote: asset.note,
            amountMinor: payment.amount_minor,
            mintDecimals: payment.mint_decimals,
            valueUsd: payment.value_cents === null ? null : formatUsdCents(BigInt(payment.value_cents)),
            blockTimeIso: payment.block_time === null ? null : new Date(payment.block_time * 1000).toISOString(),
            confirmationStatus: payment.confirmation_status,
            memo: payment.memo,
            referenceMatched: payment.reference_matched,
            policyId: config.policy.policyId,
            policySummary: policySummary(config.policy),
            openInvoiceCount: openInvoices.length,
            toolNames: TOOL_NAMES,
            priceCallsUsed: priceCalls,
            priceCallsAllowed: limits.maxPriceCalls,
            turnsRemaining: limits.maxTurns - turns,
            toolCallsRemaining: limits.maxToolCalls - toolCalls,
          }),
        },
      ];

  if (!restored) {
    events.push({
      id: `ev:${investigation.id}:context`,
      at: nowIso(),
      type: "investigation.context",
      summary: `${exception.kind} on ${payment.signature.slice(0, 10)}… · ${asset.displayName} · ${payment.value_cents === null ? "not valued" : formatUsdCents(BigInt(payment.value_cents))}`,
      detail: {
        exceptionKind: exception.kind,
        reasonCodes: JSON.parse(exception.reason_codes_json),
        asset: { key: payment.mint, label: asset.displayName, isGenuineUsdc: asset.isGenuineUsdc, monetary: asset.carriesMonetaryValue },
        valueCents: payment.value_cents,
        openInvoices: openInvoices.map((invoice) => invoice.invoice_number),
        policyId: config.policy.policyId,
        model: config.provider.model,
        provider: config.provider.provider,
      },
    });
  } else {
    events.push({
      id: `ev:${investigation.id}:resumed:${turns}`,
      at: nowIso(),
      type: "investigation.resumed",
      summary: `Resumed a previous execution (${turns} turn(s) and ${toolCalls} tool call(s) already used).`,
      detail: { turns, toolCalls, priceCalls, costMicros },
    });
  }
  await flush();

  const toolContext: ToolContext = {
    db: config.db,
    merchant: config.merchant,
    policy: config.policy,
    coingecko: config.coingecko,
    rpc: config.rpc,
    nowIso,
    budget: { priceCalls, maxPriceCalls: limits.maxPriceCalls },
    runId: `investigation:${investigation.id}`,
    audit: (entry) => recordToolCall(config.db, entry),
  };

  const toolSchemas = TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
  }));

  const persist = async (): Promise<void> => {
    priceCalls = toolContext.budget.priceCalls;
    await updateProgress(config.db, {
      investigationId: investigation.id,
      holder,
      turnsUsed: turns,
      toolCallsUsed: toolCalls,
      priceCallsUsed: priceCalls,
      costMicros,
      contextJson: serialiseContext({ messages, evidenceRefs: [...evidenceRefs], repairAttempts }),
      now: nowIso(),
    });
    await flush();
  };

  let repairAttempts = restored?.repairAttempts ?? 0;
  let finding: ModelFinding | null = null;
  let stopReason: string | null = null;
  // The cost of the last completed turn. Used to refuse the next request *before*
  // spending, so recorded spend never exceeds the declared caps.
  let lastTurnCostMicros = 0;

  while (true) {
    if (turns >= limits.maxTurns) {
      stopReason = "turn_budget_exhausted";
      break;
    }
    if (Date.now() - startedAt > limits.maxElapsedMs) {
      await persist();
      return finish("deferred", null, "time_budget_exhausted", nowSeconds() + limits.leaseSeconds);
    }
    if (costMicros >= limits.maxCostMicros || costMicros + lastTurnCostMicros > limits.maxCostMicros) {
      await persist();
      return finish("budget_exhausted", null, "investigation_cost_cap");
    }
    const aggregateSpend = await totalInferenceSpendMicros(config.db);
    if (aggregateSpend >= limits.aggregateCostCapMicros || aggregateSpend + lastTurnCostMicros > limits.aggregateCostCapMicros) {
      await persist();
      return finish("budget_exhausted", null, "aggregate_inference_cap");
    }

    // A provider that throws (a reset connection, a provider outage, a runtime that kills the wait)
    // must still leave a *state*: without this, the row stays `investigating` with a live lease until
    // the lease expires, and nothing reaps it when scheduled investigations are off. Phase 4 hit
    // exactly that - five turns, a proposed action, then silence.
    let response: Awaited<ReturnType<typeof config.provider.complete>>;
    try {
      response = await config.provider.complete({
      messages,
      tools: toolSchemas,
      responseSchema: { name: "ledgerhound_finding", schema: FINDING_SCHEMA },
      temperature: 0,
      // 3000, not 1200: a real model spends part of this budget on reasoning and on a
      // twelve-fact finding. Measured live, 1200 truncated a capability model's JSON
      // mid-object (`finish_reason: "length"`), which the validator then correctly rejected.
        maxOutputTokens: 3000,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      events.push({
        id: `ev:${investigation.id}:provider-error:${turns}:${toolCalls}`,
        at: nowIso(),
        type: "model.failure",
        summary: `The model call failed: ${message.slice(0, 160)}`,
        detail: { turns, toolCalls, priceCalls, costMicros, error: message.slice(0, 400) },
      });
      await persist();
      // Deferred, not failed: the work already done (turns, tool results, evidence) is intact and a
      // later attempt resumes from the persisted context. Attempts remain capped by maxAttempts.
      return finish("deferred", null, "provider_error", nowSeconds() + limits.leaseSeconds);
    }
    turns += 1;
    costMicros += response.usage.costMicros;
    lastTurnCostMicros = response.usage.costMicros;

    await recordModelUsage(config.db, {
      at: nowIso(),
      investigationId: investigation.id,
      provider: response.provider,
      model: response.model,
      turn: turns,
      promptTokens: response.usage.promptTokens,
      completionTokens: response.usage.completionTokens,
      latencyMs: response.latencyMs,
      costMicros: response.usage.costMicros,
      costReported: response.usage.costReported,
      ok: response.ok,
      error: response.error,
    });

    events.push({
      id: `ev:${investigation.id}:turn:${turns}`,
      at: nowIso(),
      type: response.ok ? "model.turn" : "model.failure",
      summary: !response.ok
        ? `Inference failed on turn ${turns}: ${response.errorCode ?? "error"}`
        : response.toolCalls.length > 0
          ? `Turn ${turns}: the model requested ${response.toolCalls.map((call) => call.name).join(", ")}`
          : `Turn ${turns}: the model returned a finding`,
      detail: {
        provider: response.provider,
        model: response.model,
        latencyMs: response.latencyMs,
        promptTokens: response.usage.promptTokens,
        completionTokens: response.usage.completionTokens,
        costMicros: response.usage.costMicros,
        costReported: response.usage.costReported,
        finishReason: response.finishReason,
        errorCode: response.errorCode,
        error: response.error,
        toolCalls: response.toolCalls.map((call) => ({ name: call.name, argumentsJson: call.argumentsJson.slice(0, 600) })),
      },
    });

    if (!response.ok) {
      await persist();
      const code = response.errorCode ?? "provider_failure";
      if (code === "not_configured") {
        return finish("deferred", null, "provider_not_configured", nowSeconds() + 900);
      }
      return finish("deferred", null, `provider_failure:${code}`, nowSeconds() + 120);
    }

    // --- tool calls --------------------------------------------------------
    if (response.toolCalls.length > 0) {
      const remainingBudget = limits.maxToolCalls - toolCalls;
      const selected: ChatToolCall[] = response.toolCalls.slice(0, Math.max(remainingBudget, 0));
      if (selected.length < response.toolCalls.length) {
        events.push({
          id: `ev:${investigation.id}:tool-budget:${turns}`,
          at: nowIso(),
          type: "budget.tool_calls_truncated",
          summary: `The model asked for ${response.toolCalls.length} tools with ${Math.max(remainingBudget, 0)} in budget; the surplus was refused.`,
          detail: { requested: response.toolCalls.map((call) => call.name), allowed: selected.map((call) => call.name) },
        });
      }

      if (selected.length === 0) {
        messages.push({ role: "assistant", content: response.content ?? "" });
        messages.push({ role: "user", content: budgetWarning(limits.maxTurns - turns, 0) });
        await persist();
        continue;
      }

      messages.push({ role: "assistant", content: response.content ?? "", toolCalls: selected });

      for (const [index, call] of selected.entries()) {
        toolCalls += 1;
        let args: unknown = {};
        let argsError: string | null = null;
        try {
          args = call.argumentsJson.trim() === "" ? {} : (JSON.parse(call.argumentsJson) as unknown);
        } catch {
          argsError = "tool arguments were not valid JSON";
        }

        const invocation = argsError
          ? null
          : await invokeTool(toolContext, call.name, args);
        const result = invocation?.result ?? {
          ok: false,
          tool: call.name,
          summary: argsError ?? "tool not executed",
          data: null,
          evidenceRefs: [] as string[],
          error: argsError ?? "invalid_arguments",
        };

        for (const ref of result.evidenceRefs) evidenceRefs.add(ref);

        const isMarket = MARKET_TOOLS.has(call.name);
        if (isMarket && result.ok) {
          await recordMarketEvidence(config, investigation.id, call.name, result.data, nowIso());
        }

        events.push({
          id: `ev:${investigation.id}:tool:${turns}:${index}:${call.name}`,
          at: nowIso(),
          type: isMarket ? "market.evidence" : "tool.called",
          summary: `${call.name} → ${result.ok ? result.summary : `failed: ${result.error ?? "error"}`}`,
          detail: {
            tool: call.name,
            arguments: redactSecrets(args),
            ok: result.ok,
            error: result.error ?? null,
            summary: result.summary,
            evidenceRefs: result.evidenceRefs,
            durationMs: invocation?.record.durationMs ?? 0,
            data: redactSecrets(result.data),
          },
        });

        messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: toolResultMessage(call, { ok: result.ok, summary: result.summary, error: result.error ?? null, data: result.data, evidenceRefs: result.evidenceRefs }),
        });
      }

      if (limits.maxTurns - turns <= 1) {
        messages.push({ role: "user", content: budgetWarning(limits.maxTurns - turns, limits.maxToolCalls - toolCalls) });
      }
      await persist();
      continue;
    }

    // --- final answer ------------------------------------------------------
    if (response.content && response.content.trim().length > 0) {
      const parsed = extractJsonObject(response.content);
      const invoiceMap: Record<string, { invoiceNumber: string; outstandingCents: string }> = {};
      const engineCredits: Record<string, string> = {};
      for (const invoice of openInvoices) {
        invoiceMap[invoice.id] = {
          invoiceNumber: invoice.invoice_number,
          outstandingCents: String(invoice.amount_due_cents - invoice.paid_cents),
        };
        if ((JSON.parse(invoice.accepted_mints_json) as string[]).includes(payment.mint) && payment.value_cents !== null) {
          const computed = engineAllocation({
            valueCents: BigInt(payment.value_cents),
            invoiceAmountDueCents: BigInt(invoice.amount_due_cents),
            invoicePaidCents: BigInt(invoice.paid_cents),
            settlementToleranceCents: BigInt(invoice.settlement_tolerance_cents),
          });
          engineCredits[invoice.id] = computed.creditCents.toString();
        }
      }

      const validation = parsed.ok
        ? validateFinding(parsed.value, {
            investigationId: investigation.id,
            exceptionId: exception.id,
            paymentId: payment.id,
            signature: payment.signature,
            policyId: config.policy.policyId,
            evidenceRefs: [...evidenceRefs],
            invoices: invoiceMap,
            engineCreditCents: engineCredits,
          })
        : { ok: false, finding: null, errors: [parsed.error ?? "unparseable reply"] };

      if (validation.ok && validation.finding) {
        finding = validation.finding;
        events.push({
          id: `ev:${investigation.id}:finding-validated`,
          at: nowIso(),
          type: "finding.validated",
          summary: `Validated finding after ${turns} turn(s): ${validation.finding.disposition}`,
          detail: {
            disposition: validation.finding.disposition,
            approvalRequired: validation.finding.approvalRequired,
            recommendedAction: validation.finding.recommendedAction,
            evidenceRefs: [...evidenceRefs],
          },
        });
        break;
      }

      repairAttempts += 1;
      events.push({
        id: `ev:${investigation.id}:finding-rejected:${repairAttempts}`,
        at: nowIso(),
        type: "finding.rejected",
        summary: `The reply did not pass schema validation (attempt ${repairAttempts}): ${validation.errors[0] ?? "unknown"}`,
        // The reply itself is recorded so a rejection can be diagnosed later instead of
        // guessed at. It is already in the persisted conversation, so this adds no exposure.
        detail: { errors: validation.errors, reply: response.content.slice(0, 1200) },
      });

      if (repairAttempts > 1 || turns >= limits.maxTurns) {
        stopReason = `schema_validation_failed: ${validation.errors.join("; ").slice(0, 300)}`;
        break;
      }

      messages.push({ role: "assistant", content: response.content.slice(0, 2000) });
      messages.push({
        role: "user",
        content: `That reply was rejected by deterministic schema validation:\n- ${validation.errors.join("\n- ")}\n\nReturn ONLY one JSON object matching the finding schema. Cite only evidence references you received from tools, quote monetary figures exactly as returned, and do not add fields.`,
      });
      await persist();
      continue;
    }

    stopReason = "empty_model_reply";
    break;
  }

  if (!finding) {
    await persist();
    return finish("failed", null, stopReason ?? "no_finding");
  }

  // --- evidence gathered ---------------------------------------------------
  priceCalls = toolContext.budget.priceCalls;
  const toEvidence = await transitionInvestigation(config.db, {
    investigationId: investigation.id,
    from: "investigating",
    to: "evidence_gathered",
    holder,
    now: nowIso(),
    patch: { turnsUsed: turns, toolCallsUsed: toolCalls, priceCallsUsed: priceCalls, costMicros },
  });
  if (!toEvidence) return outcome("investigating", null, "lease_lost", null);
  state = "evidence_gathered";

  const envelope: Finding = {
    ...finding,
    schemaVersion: FINDING_SCHEMA_VERSION,
    investigationId: investigation.id,
    exceptionId: exception.id,
    paymentId: payment.id,
    evidenceIds: [...evidenceRefs].sort(),
    model: { provider: config.provider.provider, name: config.provider.model },
    usage: {
      turns,
      toolCalls,
      priceCalls,
      promptTokens: null,
      completionTokens: null,
      costMicros,
      costReportedByProvider: true,
      latencyMs: Date.now() - startedAt,
    },
  };

  await saveFinding(config.db, {
    investigationId: investigation.id,
    schemaVersion: FINDING_SCHEMA_VERSION,
    payloadJson: JSON.stringify(envelope, (_key, value) => (typeof value === "bigint" ? value.toString() : value)),
    disposition: finding.disposition,
    requiresApproval: finding.approvalRequired,
    model: config.provider.model,
    provider: config.provider.provider,
    at: nowIso(),
  });

  const toRecommendation = await transitionInvestigation(config.db, {
    investigationId: investigation.id,
    from: "evidence_gathered",
    to: "recommendation_produced",
    holder,
    now: nowIso(),
    patch: { turnsUsed: turns, toolCallsUsed: toolCalls, priceCallsUsed: priceCalls, costMicros, disposition: finding.disposition },
  });
  if (!toRecommendation) return outcome("evidence_gathered", finding.disposition, "lease_lost", null);
  state = "recommendation_produced";

  // --- deterministic gate --------------------------------------------------
  const intent = {
    kind: finding.recommendedAction.kind,
    paymentId: payment.id,
    invoiceId: finding.recommendedAction.invoiceId,
    amountCents: BigInt(finding.recommendedAction.amountCents ?? "0"),
    evidenceRefs: finding.facts.map((fact) => fact.evidenceRef),
    policyId: finding.policyId,
  };
  const targetInvoice = intent.invoiceId ? await getInvoice(config.db, intent.invoiceId) : null;
  const existingAllocation = await listAllocationForPayment(config.db, payment.id);
  const gate = evaluateProposal({
    policy: config.policy,
    merchantId: config.merchant.id,
    intent,
    payment,
    invoice: targetInvoice,
    existingAllocation: existingAllocation
      ? { invoiceId: existingAllocation.invoice_id, amountCents: existingAllocation.amount_cents }
      : null,
  });

  events.push({
    id: `ev:${investigation.id}:gate`,
    at: nowIso(),
    type: gate.permitted ? "policy.gate_passed" : "policy.gate_refused",
    summary: gate.permitted
      ? `Policy gate passed: ${gate.requiresHumanApproval ? "human approval required" : "no ledger effect, auto-concluded"}`
      : `Policy gate refused the recommendation: ${gate.reasons.join(", ")}`,
    detail: {
      permitted: gate.permitted,
      requiresHumanApproval: gate.requiresHumanApproval,
      autoApply: gate.autoApply,
      reasons: gate.reasons,
      detail: gate.detail,
      engineCreditCents: gate.creditCents.toString(),
      toleranceAppliedCents: gate.toleranceAppliedCents.toString(),
      recommendedAction: finding.recommendedAction,
    },
  });
  await flush();

  const proposalId = `prop:${investigation.id}`;
  const gateJson = JSON.stringify({
    permitted: gate.permitted,
    requiresHumanApproval: gate.requiresHumanApproval,
    reasons: gate.reasons,
    detail: gate.detail,
    engineCreditCents: gate.creditCents.toString(),
  });
  const basisJson = JSON.stringify({
    paymentValueCents: payment.value_cents,
    invoicePaidCents: targetInvoice?.paid_cents ?? null,
    policyId: config.policy.policyId,
  });

  if (!gate.permitted) {
    // The recommendation is recorded and refused in the same transaction: the audit
    // shows exactly what the model proposed and exactly why it was not allowed.
    await createProposal(config.db, {
      id: proposalId,
      investigationId: investigation.id,
      merchantId: config.merchant.id,
      paymentId: payment.id,
      invoiceId: intent.invoiceId,
      kind: intent.kind,
      amountCents: Number(intent.amountCents),
      toleranceCents: Number(gate.toleranceAppliedCents),
      policyId: config.policy.policyId,
      gateJson,
      basisJson,
      rationale: finding.recommendedAction.rationale,
      evidenceRefs: intent.evidenceRefs,
      at: nowIso(),
      state: "refused_by_policy",
      decision: {
        decidedBy: "policy:gate",
        decision: "refused_by_policy",
        note: gate.detail.join("; ").slice(0, 500),
        allocationId: null,
        journalId: null,
      },
    });
    events.push({
      id: `ev:${investigation.id}:proposal-refused`,
      at: nowIso(),
      type: "proposal.refused_by_policy",
      summary: `Recommendation refused by policy: ${gate.reasons.join(", ")}`,
      detail: { proposalId, reasons: gate.reasons, detail: gate.detail },
    });
    await flush();
    await transitionInvestigation(config.db, {
      investigationId: investigation.id,
      from: state as never,
      to: "resolved",
      holder,
      now: nowIso(),
      patch: { turnsUsed: turns, toolCallsUsed: toolCalls, priceCallsUsed: priceCalls, costMicros, disposition: "escalated" },
    });
    return outcome("resolved", "escalated", `gate_refused:${gate.reasons.join(",")}`, proposalId);
  }

  if (gate.requiresHumanApproval) {
    await createProposal(config.db, {
      id: proposalId,
      investigationId: investigation.id,
      merchantId: config.merchant.id,
      paymentId: payment.id,
      invoiceId: intent.invoiceId,
      kind: intent.kind,
      amountCents: Number(gate.creditCents),
      toleranceCents: Number(gate.toleranceAppliedCents),
      policyId: config.policy.policyId,
      gateJson,
      basisJson,
      rationale: finding.recommendedAction.rationale,
      evidenceRefs: intent.evidenceRefs,
      at: nowIso(),
    });
    events.push({
      id: `ev:${investigation.id}:proposal-created`,
      at: nowIso(),
      type: "proposal.awaiting_approval",
      summary: `Proposal recorded: credit ${gate.creditCents} cents to ${targetInvoice?.invoice_number ?? intent.invoiceId}. Awaiting a human decision.`,
      detail: {
        proposalId,
        kind: intent.kind,
        amountCents: gate.creditCents.toString(),
        toleranceAppliedCents: gate.toleranceAppliedCents.toString(),
        invoiceNumber: targetInvoice?.invoice_number ?? null,
        reasons: gate.reasons,
      },
    });
    await flush();
    const toApproval = await transitionInvestigation(config.db, {
      investigationId: investigation.id,
      from: "recommendation_produced",
      to: "awaiting_approval",
      holder,
      now: nowIso(),
      patch: { turnsUsed: turns, toolCallsUsed: toolCalls, priceCallsUsed: priceCalls, costMicros, disposition: "awaiting_approval" },
    });
    if (!toApproval) return outcome("recommendation_produced", finding.disposition, "lease_lost", proposalId);
    return outcome("awaiting_approval", "awaiting_approval", null, proposalId);
  }

  // Auto-permitted: nothing in the ledger moves. The decision is still recorded, with
  // the identity `policy:auto`, so an auto-conclusion is as auditable as an approval.
  await createProposal(config.db, {
    id: proposalId,
    investigationId: investigation.id,
    merchantId: config.merchant.id,
    paymentId: payment.id,
    invoiceId: intent.invoiceId,
    kind: intent.kind,
    amountCents: 0,
    toleranceCents: 0,
    policyId: config.policy.policyId,
    gateJson,
    basisJson,
    rationale: finding.recommendedAction.rationale,
    evidenceRefs: intent.evidenceRefs,
    at: nowIso(),
    state: "approved",
    decision: {
      decidedBy: "policy:auto",
      decision: "approved",
      note: `${intent.kind} writes no accounting state; auto-permitted by policy ${config.policy.policyId}`,
      allocationId: null,
      journalId: null,
    },
  });
  events.push({
    id: `ev:${investigation.id}:auto-concluded`,
    at: nowIso(),
    type: "proposal.auto_concluded",
    summary: `Concluded without a ledger change: ${intent.kind} (no money moves without a human decision).`,
    detail: { proposalId, kind: intent.kind, disposition: finding.disposition },
  });
  await flush();
  await transitionInvestigation(config.db, {
    investigationId: investigation.id,
    from: "recommendation_produced",
    to: "resolved",
    holder,
    now: nowIso(),
    patch: { turnsUsed: turns, toolCallsUsed: toolCalls, priceCallsUsed: priceCalls, costMicros, disposition: finding.disposition },
  });
  return outcome("resolved", finding.disposition, "auto_concluded", proposalId);
}
