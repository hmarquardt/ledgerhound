/**
 * CoinGecko REST client (fetch-only, no dependencies).
 *
 * Every call is recorded in a usage ledger so LedgerHound's own consumption can
 * be reported separately from other Elastic Banana projects that share the same
 * account entitlement. The API key is never logged, echoed or persisted.
 */

import type { PriceSample, PriceSeries } from "./pricing.ts";
import { usdMicrosFromJsonNumber } from "./pricing.ts";

export type CoinGeckoHost = "pro-api.coingecko.com" | "api.coingecko.com";

export interface UsageEntry {
  readonly at: string;
  readonly host: CoinGeckoHost;
  readonly endpoint: string;
  readonly httpStatus: number;
  /** Documented REST pricing: one credit per call. */
  readonly credits: number;
  readonly note: string;
}

export class CoinGeckoError extends Error {
  readonly httpStatus: number;
  readonly bodySnippet: string;
  constructor(httpStatus: number, bodySnippet: string) {
    super(`CoinGecko HTTP ${httpStatus}: ${bodySnippet.slice(0, 200)}`);
    this.name = "CoinGeckoError";
    this.httpStatus = httpStatus;
    this.bodySnippet = bodySnippet;
  }
}

export interface CoinGeckoOptions {
  readonly apiKey: string;
  readonly host?: CoinGeckoHost;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

export interface KeyStatus {
  readonly plan: string;
  readonly requestsPerMinute: number;
  readonly monthlyCreditLimit: number;
  readonly monthlyCallsUsed: number;
  readonly monthlyCallsRemaining: number;
  readonly usage: UsageEntry;
}

export interface CoinDetail {
  readonly assetId: string;
  readonly marketCapUsd: number | null;
  readonly totalVolumeUsd: number | null;
  readonly priceChangePercentage24h: number | null;
  readonly lastUpdated: string | null;
  readonly usage: UsageEntry;
}

export interface MarketChartResult {
  readonly series: PriceSeries;
  readonly usage: UsageEntry;
  readonly request: {
    readonly host: CoinGeckoHost;
    readonly path: string;
    readonly fromIso: string;
    readonly toIso: string;
    readonly samplesReturned: number;
  };
}

export function isoFromUnix(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

export class CoinGeckoClient {
  readonly #apiKey: string;
  readonly #host: CoinGeckoHost;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly usage: UsageEntry[] = [];

  constructor(options: CoinGeckoOptions) {
    if (!options.apiKey || options.apiKey.trim().length < 8) {
      throw new Error("CoinGecko API key is missing");
    }
    this.#apiKey = options.apiKey.trim();
    this.#host = options.host ?? "pro-api.coingecko.com";
    // Bind to globalThis: storing the bare `fetch` function on an instance and
    // calling it as a method makes `this` the client, which Workerd rejects with
    // "Illegal invocation" (Node tolerates it, so this only shows up in the Worker).
    const fetchImpl = options.fetchImpl ?? fetch;
    this.#fetch = fetchImpl.bind(globalThis) as typeof fetch;
    this.#now = options.now ?? (() => Math.floor(Date.now() / 1000));
  }

  async #get(path: string): Promise<unknown> {
    const url = `https://${this.#host}/api/v3${path}`;
    const header = this.#host === "pro-api.coingecko.com" ? "x-cg-pro-api-key" : "x-cg-demo-api-key";
    const response = await this.#fetch(url, {
      headers: { [header]: this.#apiKey, accept: "application/json" },
    });
    const body = await response.text();
    const endpoint = path.split("?")[0] ?? path;
    this.usage.push({
      at: new Date(this.#now() * 1000).toISOString(),
      host: this.#host,
      endpoint,
      httpStatus: response.status,
      credits: 1,
      note: response.ok ? "ok" : "error",
    });
    if (!response.ok) throw new CoinGeckoError(response.status, body);
    return JSON.parse(body) as unknown;
  }

  /** Authoritative account-level usage meter (documented endpoint). */
  async keyStatus(): Promise<KeyStatus> {
    const raw = (await this.#get("/key")) as {
      plan?: string;
      rate_limit_request_per_minute?: number;
      monthly_call_credit?: number;
      current_total_monthly_calls?: number;
      current_remaining_monthly_calls?: number;
    };
    const usage = this.usage[this.usage.length - 1];
    if (!usage) throw new Error("usage ledger is empty after /key");
    return {
      plan: raw.plan ?? "unknown",
      requestsPerMinute: raw.rate_limit_request_per_minute ?? 0,
      monthlyCreditLimit: raw.monthly_call_credit ?? 0,
      monthlyCallsUsed: raw.current_total_monthly_calls ?? 0,
      monthlyCallsRemaining: raw.current_remaining_monthly_calls ?? 0,
      usage,
    };
  }

  /**
   * Historical price samples for a coin within a window. Granularity is chosen
   * by CoinGecko (auto-granularity); what was actually received is reported
   * rather than assuming a resolution.
   */
  async marketChartRange(
    coinId: string,
    fromUnix: number,
    toUnix: number,
  ): Promise<MarketChartResult> {
    const path = `/coins/${encodeURIComponent(coinId)}/market_chart/range?vs_currency=usd&from=${fromUnix}&to=${toUnix}`;
    const raw = (await this.#get(path)) as { prices?: unknown };
    if (!Array.isArray(raw.prices)) {
      throw new Error("CoinGecko response did not contain a prices array");
    }
    const samples: PriceSample[] = [];
    for (const entry of raw.prices) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const timestampMs = Number(entry[0]);
      const price = entry[1];
      samples.push({
        asOfUnix: Math.floor(timestampMs / 1000),
        priceUsdMicros: usdMicrosFromJsonNumber(price),
      });
    }
    samples.sort((a, b) => a.asOfUnix - b.asOfUnix);

    let granularitySeconds = 0;
    for (let i = 1; i < samples.length; i += 1) {
      const delta = (samples[i] as PriceSample).asOfUnix - (samples[i - 1] as PriceSample).asOfUnix;
      if (delta > 0 && (granularitySeconds === 0 || delta < granularitySeconds)) {
        granularitySeconds = delta;
      }
    }

    const usage = this.usage[this.usage.length - 1];
    if (!usage) throw new Error("usage ledger is empty after market_chart/range");
    return {
      series: {
        source: "coingecko",
        sourceRef: `coingecko:${this.#host}:${path}`,
        assetId: coinId,
        samples,
        retrievedAtUnix: this.#now(),
        granularitySeconds,
      },
      usage,
      request: {
        host: this.#host,
        path,
        fromIso: isoFromUnix(fromUnix),
        toIso: isoFromUnix(toUnix),
        samplesReturned: samples.length,
      },
    };
  }

  /**
   * Coarse market-quality signals for a coin. Used by the agent to judge whether a
   * price is trustworthy (very thin volume makes a valuation suspect) — it is never
   * used to price a payment.
   */
  async coinDetails(coinId: string): Promise<CoinDetail> {
    const path = `/coins/${encodeURIComponent(coinId)}?localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false`;
    const raw = (await this.#get(path)) as {
      market_data?: {
        current_price?: { usd?: number };
        market_cap?: { usd?: number };
        total_volume?: { usd?: number };
        price_change_percentage_24h?: number | null;
        last_updated?: string | null;
      };
    };
    const usage = this.usage[this.usage.length - 1];
    if (!usage) throw new Error("usage ledger is empty after coin detail request");
    return {
      assetId: coinId,
      marketCapUsd: raw.market_data?.market_cap?.usd ?? null,
      totalVolumeUsd: raw.market_data?.total_volume?.usd ?? null,
      priceChangePercentage24h: raw.market_data?.price_change_percentage_24h ?? null,
      lastUpdated: raw.market_data?.last_updated ?? null,
      usage,
    };
  }
}
