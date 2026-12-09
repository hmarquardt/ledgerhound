/**
 * Pipeline orchestration.
 *
 * Each stage commits its own work before the next begins, so a failure or a hard
 * budget stop never loses what earlier stages established:
 *
 *   discovery  -> signatures recorded (durable)
 *   verify     -> payments + immutable evidence recorded (durable)
 *   valuation  -> valuation attempts recorded (durable, retryable)
 *   reconcile  -> allocation / exception / journal (one atomic batch per payment)
 *
 * The whole run is guarded by a lease so overlapping cron invocations cannot
 * stampede the RPC endpoint.
 */

import type { CoinGeckoClient } from "../core/coingecko.ts";
import type { MerchantPolicy } from "../core/policy.ts";
import { redactSecretsInText, sanitizeRpcEndpoint } from "../core/redact.ts";
import type { RpcClient } from "../core/solana.ts";
import type { D1Like } from "../db/d1.ts";
import type { MerchantRow } from "../db/rows.ts";
import { acquireIngestLock, assertLease, finishRun, LeaseLost, logRpcUsage, releaseIngestLock, startRun } from "../db/store.ts";
import { BudgetExceeded } from "./context.ts";
import type { Budget, PipelineDeps, RpcCallRecord } from "./context.ts";
import { advanceSafeCursors, assertNetworkIdentity, runDiscovery } from "./discovery.ts";
import { runReconciliation } from "./reconcileStage.ts";
import { runValuation } from "./valuate.ts";
import { runVerification } from "./verify.ts";

export interface PipelineLimits {
  readonly maxRpcCalls: number;
  readonly maxPriceCalls: number;
  readonly verifyBatch: number;
  readonly valuationBatch: number;
  readonly reconcileBatch: number;
  readonly lockTtlSeconds: number;
}

export const DEFAULT_LIMITS: PipelineLimits = {
  maxRpcCalls: 40,
  maxPriceCalls: 6,
  verifyBatch: 20,
  valuationBatch: 20,
  reconcileBatch: 50,
  lockTtlSeconds: 120,
};

export interface PipelineConfig {
  readonly db: D1Like;
  readonly rpc: RpcClient;
  readonly rpcEndpoint: string;
  readonly coingecko: CoinGeckoClient | null;
  readonly merchant: MerchantRow;
  readonly policy: MerchantPolicy;
  readonly limits?: Partial<PipelineLimits>;
  readonly now?: () => Date;
}

export interface RunSummary {
  readonly runId: string;
  readonly state: "completed" | "failed" | "skipped";
  readonly trigger: string;
  readonly stats: Record<string, unknown>;
  readonly notes: readonly string[];
  readonly budgetExhausted: boolean;
  readonly errors: readonly string[];
  readonly durationMs: number;
}

export async function runPipeline(config: PipelineConfig, trigger: string): Promise<RunSummary> {
  const limits = { ...DEFAULT_LIMITS, ...config.limits };
  const clock = config.now ?? (() => new Date());
  const nowIso = () => clock().toISOString();
  const nowSeconds = () => Math.floor(clock().getTime() / 1000);
  const startedAt = Date.now();
  const runId = `run:${trigger}:${nowIso()}`;

  const holder = `${runId}:${Math.random().toString(36).slice(2, 8)}`;
  const claim = await acquireIngestLock(config.db, holder, nowSeconds(), limits.lockTtlSeconds);
  if (!claim.acquired || claim.generation === null) {
    return {
      runId,
      state: "skipped",
      trigger,
      stats: { reason: "another pipeline run holds the lease" },
      notes: [],
      budgetExhausted: false,
      errors: [],
      durationMs: Date.now() - startedAt,
    };
  }
  // The generation is the fencing token every state-changing write of this run is
  // conditioned on. If another worker takes the lease over, this run's writes stop
  // applying and it must not report success.
  const generation = claim.generation;
  const lease = { holder, generation };

  await startRun(config.db, { id: runId, trigger, now: nowIso() });

  const budget: Budget = { rpcCalls: 0, priceCalls: 0, maxRpcCalls: limits.maxRpcCalls, maxPriceCalls: limits.maxPriceCalls };
  const rpcLog: RpcCallRecord[] = [];
  const notes: string[] = [];

  const safeRpcEndpoint = sanitizeRpcEndpoint(config.rpcEndpoint);

  const deps: PipelineDeps = {
    db: config.db,
    rpc: config.rpc,
    rpcEndpoint: safeRpcEndpoint,
    coingecko: config.coingecko,
    merchant: config.merchant,
    policy: config.policy,
    runId,
    nowIso,
    nowSeconds,
    budget,
    rpcLog,
    notes,
  };

  let budgetExhausted = false;
  const errors: string[] = [];
  const stats: Record<string, unknown> = {};
  let state: RunSummary["state"] = "completed";

  try {
    // Fail closed on a wrong-cluster endpoint before recording anything.
    await assertNetworkIdentity(deps);
    const discovery = await runDiscovery(deps);
    // Re-check ownership between stages: a worker whose lease was taken over stops
    // before it writes anything further, instead of racing the new holder.
    await assertLease(config.db, holder, generation);
    stats.verification = await runVerification(deps, limits.verifyBatch);
    await assertLease(config.db, holder, generation);
    stats.valuation = await runValuation(deps, limits.valuationBatch);
    await assertLease(config.db, holder, generation);
    stats.reconciliation = await runReconciliation(deps, limits.reconcileBatch, lease);

    // Cursors move last, and only over pages with no unresolved work left, so a
    // crash or an outage earlier in this run cannot let a cursor skip a payment.
    await assertLease(config.db, holder, generation);
    const cursors = await advanceSafeCursors(deps, discovery.pages);
    discovery.cursorsAdvanced = cursors.advanced;
    discovery.cursorsHeld = cursors.held;
    stats.discovery = discovery;
  } catch (error) {
    if (error instanceof BudgetExceeded) {
      budgetExhausted = true;
      state = "completed";
      notes.push(`stopped early: ${error.message}`);
    } else if (error instanceof LeaseLost) {
      // Not a failure of the work: this run was superseded. It committed nothing
      // under the lost lease, and the new holder owns the remaining work.
      state = "skipped";
      notes.push(`superseded: ${error.message}`);
    } else {
      state = "failed";
      errors.push(redactSecretsInText(error instanceof Error ? error.message : String(error)));
    }
  } finally {
    for (const record of rpcLog) {
      try {
        await logRpcUsage(config.db, {
          endpoint: safeRpcEndpoint,
          method: record.method,
          ok: record.ok,
          httpStatus: record.httpStatus,
          runId,
          at: record.at,
        });
      } catch {
        // Usage logging is best-effort and must never fail a run.
      }
    }
    const summary: RunSummary = {
      runId,
      state,
      trigger,
      stats: { ...stats, budget: { rpcCalls: budget.rpcCalls, priceCalls: budget.priceCalls } },
      notes,
      budgetExhausted,
      errors,
      durationMs: Date.now() - startedAt,
    };
    await finishRun(config.db, {
      id: runId,
      state,
      stats: { ...summary.stats, notes, errors, budgetExhausted },
      error: errors[0] ?? null,
      now: nowIso(),
    });
    await releaseIngestLock(config.db, holder, generation);
    return summary;
  }
}
