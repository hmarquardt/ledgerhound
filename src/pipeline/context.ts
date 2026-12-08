/** Shared pipeline context: dependencies, budgets and logging. */

import type { RpcClient } from "../core/solana.ts";
import { RpcError } from "../core/solana.ts";
import type { CoinGeckoClient } from "../core/coingecko.ts";
import type { MerchantPolicy } from "../core/policy.ts";
import type { D1Like } from "../db/d1.ts";
import type { MerchantRow } from "../db/rows.ts";

export class BudgetExceeded extends Error {
  readonly kind: "rpc" | "price";
  constructor(kind: "rpc" | "price", limit: number) {
    super(`${kind} budget of ${limit} calls exhausted for this run`);
    this.name = "BudgetExceeded";
    this.kind = kind;
  }
}

export interface Budget {
  rpcCalls: number;
  priceCalls: number;
  readonly maxRpcCalls: number;
  readonly maxPriceCalls: number;
}

export interface RpcCallRecord {
  readonly method: string;
  readonly ok: boolean;
  readonly httpStatus: number | null;
  readonly at: string;
}

export interface PipelineDeps {
  readonly db: D1Like;
  readonly rpc: RpcClient;
  readonly rpcEndpoint: string;
  readonly coingecko: CoinGeckoClient | null;
  readonly merchant: MerchantRow;
  readonly policy: MerchantPolicy;
  readonly runId: string;
  readonly nowIso: () => string;
  readonly nowSeconds: () => number;
  readonly budget: Budget;
  readonly rpcLog: RpcCallRecord[];
  readonly notes: string[];
}

/**
 * Wraps the RPC client so every call is counted against the run budget and
 * recorded. The budget is a hard stop: an exhausted budget aborts the run with
 * the work already done left intact and retryable.
 */
/** 429 and 5xx are transient on public endpoints; retry them with backoff. */
function isTransient(error: unknown): boolean {
  if (!(error instanceof RpcError)) return false;
  const status = error.details.httpStatus;
  return status === 429 || status === null || (status >= 500 && status <= 599);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Budgeted RPC client with bounded retry.
 *
 * Rate limits are ordinary on shared endpoints, so a transient failure is retried a
 * few times with exponential backoff and jitter before the call is reported as
 * failed. Each attempt is charged to the run budget, so retries cannot silently
 * multiply traffic, and a call that still fails leaves its transaction unresolved
 * (never advanced past) for the next run.
 */
export function budgetedRpc(deps: PipelineDeps): RpcClient {
  return {
    async call<T>(method: string, params: unknown[]): Promise<T> {
      const maxAttempts = 4;
      let lastError: unknown = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (deps.budget.rpcCalls >= deps.budget.maxRpcCalls) {
          throw new BudgetExceeded("rpc", deps.budget.maxRpcCalls);
        }
        deps.budget.rpcCalls += 1;
        const at = deps.nowIso();
        try {
          const result = await deps.rpc.call<T>(method, params);
          deps.rpcLog.push({ method, ok: true, httpStatus: 200, at });
          return result;
        } catch (error) {
          const httpStatus = error instanceof RpcError ? error.details.httpStatus : null;
          deps.rpcLog.push({ method, ok: false, httpStatus, at });
          lastError = error;
          if (!isTransient(error) || attempt === maxAttempts) break;
          const backoff = 250 * 2 ** (attempt - 1) + Math.floor(Math.random() * 120);
          deps.notes.push(`retry ${method} after HTTP ${httpStatus ?? "network"} in ${backoff}ms`);
          await sleep(backoff);
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    },
  };
}
