/**
 * Stage 3 — valuation.
 *
 * Turns a verified amount into USD with evidence, or blocks it. This stage never
 * touches an invoice: an unpriced payment simply stays unvalued, keeps its
 * evidence, and is retried on a later run without duplicating any accounting
 * effect (the valuation row is keyed by attempt number).
 *
 * CoinGecko outages are ordinary: the payment is recorded as blocked with
 * `price_unavailable` and retried, rather than being estimated.
 */

import { CoinGeckoError } from "../core/coingecko.ts";
import { findAcceptedMint } from "../core/policy.ts";
import { valueTransfer } from "../core/pricing.ts";
import type { PriceSeries } from "../core/pricing.ts";
import type { PaymentRow } from "../db/rows.ts";
import { recordValuation } from "../db/store.ts";
import { logApiUsage } from "../db/store.ts";
import { listPaymentsNeedingValuation } from "../db/queries.ts";
import { paymentToFact } from "./facts.ts";
import { BudgetExceeded } from "./context.ts";
import type { PipelineDeps } from "./context.ts";

export interface ValuationStats {
  attempted: number;
  valued: number;
  blocked: number;
  priceCalls: number;
  errors: string[];
}

/** Price series cached per run, keyed by asset and sample window. */
type SeriesCache = Map<string, PriceSeries | null>;

async function seriesFor(
  deps: PipelineDeps,
  cache: SeriesCache,
  assetId: string,
  blockTime: number,
): Promise<{ series: PriceSeries | null; error: string | null }> {
  const bucket = Math.floor(blockTime / 3600);
  const key = `${assetId}:${bucket}`;
  if (cache.has(key)) {
    const cached = cache.get(key) as PriceSeries | null;
    return { series: cached, error: cached === null ? "no price series available" : null };
  }
  if (!deps.coingecko) {
    cache.set(key, null);
    return { series: null, error: "CoinGecko is not configured" };
  }
  if (deps.budget.priceCalls >= deps.budget.maxPriceCalls) {
    throw new BudgetExceeded("price", deps.budget.maxPriceCalls);
  }
  deps.budget.priceCalls += 1;
  try {
    const result = await deps.coingecko.marketChartRange(assetId, blockTime - 900, blockTime + 900);
    cache.set(key, result.series);
    await logApiUsage(deps.db, {
      provider: "coingecko",
      endpoint: result.request.path,
      httpStatus: result.usage.httpStatus,
      credits: result.usage.credits,
      runId: deps.runId,
      at: deps.nowIso(),
      note: `${result.series.samples.length} samples at ${result.series.granularitySeconds}s`,
    });
    return { series: result.series, error: null };
  } catch (error) {
    cache.set(key, null);
    const httpStatus = error instanceof CoinGeckoError ? error.httpStatus : null;
    await logApiUsage(deps.db, {
      provider: "coingecko",
      endpoint: `coins/${assetId}/market_chart/range`,
      httpStatus,
      credits: 1,
      runId: deps.runId,
      at: deps.nowIso(),
      note: error instanceof Error ? error.message.slice(0, 160) : "request failed",
    });
    return { series: null, error: error instanceof Error ? error.message.slice(0, 200) : "price request failed" };
  }
}

export async function runValuation(deps: PipelineDeps, limit = 25): Promise<ValuationStats> {
  const stats: ValuationStats = { attempted: 0, valued: 0, blocked: 0, priceCalls: 0, errors: [] };
  const cache: SeriesCache = new Map();
  const payments = await listPaymentsNeedingValuation(deps.db, deps.merchant.id, limit);

  for (const row of payments as PaymentRow[]) {
    stats.attempted += 1;
    const fact = paymentToFact(row);
    const accepted = findAcceptedMint(deps.policy, fact.mint);
    const nowSeconds = deps.nowSeconds();

    let valuation;
    if (!accepted) {
      valuation = valueTransfer(fact, deps.policy, null, nowSeconds);
    } else if (accepted.method === "issuer_peg_usd") {
      valuation = valueTransfer(fact, deps.policy, null, nowSeconds);
    } else {
      if (fact.blockTime === null) {
        valuation = valueTransfer(fact, deps.policy, null, nowSeconds);
      } else {
        let series: PriceSeries | null = null;
        let priceError: string | null = null;
        try {
          const result = await seriesFor(deps, cache, accepted.priceAssetId ?? "", fact.blockTime);
          series = result.series;
          priceError = result.error;
          stats.priceCalls += series === null ? 0 : 1;
        } catch (error) {
          if (error instanceof BudgetExceeded) {
            deps.notes.push("price budget exhausted; remaining payments stay queued for a later run");
            return stats;
          }
          priceError = error instanceof Error ? error.message : String(error);
        }
        valuation = valueTransfer(fact, deps.policy, series, nowSeconds);
        if (valuation.status === "unpriced" && priceError) {
          valuation = { ...valuation, detail: `${valuation.detail ?? ""} (${priceError})` };
        }
      }
    }

    await recordValuation(deps.db, {
      paymentId: row.id,
      merchantId: deps.merchant.id,
      attempt: row.valuation_attempts + 1,
      valuation,
      now: deps.nowIso(),
    });

    if (valuation.status === "valued") stats.valued += 1;
    else stats.blocked += 1;
  }

  return stats;
}
