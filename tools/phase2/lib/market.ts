/**
 * Market data for evaluation runs: captured once, replayed identically, or withheld.
 *
 * Why replay instead of calling CoinGecko per run:
 *   - every candidate model must reason over *the same* samples, otherwise a difference
 *     in disposition could be a difference in data rather than a difference in the model;
 *   - a rate limit in the middle of a comparison would silently make one model look worse;
 *   - the capture itself is a real, recorded CoinGecko call (see captureMarketWindow), so
 *     the replayed numbers are provider evidence, not invented ones.
 *
 * The live Worker runs use the real client; only the comparison harness replays.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { CoinGeckoClient, CoinGeckoError } from "../../../src/core/coingecko.ts";
import type { CoinDetail, CoinGeckoHost, MarketChartResult, UsageEntry } from "../../../src/core/coingecko.ts";

/** Minimal surface the investigation tools actually use. */
export interface MarketClient {
  marketChartRange(coinId: string, fromUnix: number, toUnix: number): Promise<MarketChartResult>;
  coinDetails(coinId: string): Promise<CoinDetail>;
}

export interface RecordedMarket {
  readonly capturedAtIso: string;
  readonly host: CoinGeckoHost;
  readonly coinId: string;
  readonly requestedWindow: { readonly fromUnix: number; readonly toUnix: number };
  readonly endpointPath: string;
  readonly granularitySeconds: number;
  readonly samples: ReadonlyArray<{ readonly asOfUnix: number; readonly priceUsdMicros: string }>;
  readonly coinDetail: {
    readonly marketCapUsd: number | null;
    readonly totalVolumeUsd: number | null;
    readonly priceChangePercentage24h: number | null;
    readonly lastUpdated: string | null;
  };
  /** True when the numbers came from a live HTTP 200 from CoinGecko. */
  readonly liveCapture: boolean;
}

function usage(entry: Partial<UsageEntry> & { endpoint: string }): UsageEntry {
  return {
    at: new Date().toISOString(),
    host: (entry.host ?? "pro-api.coingecko.com") as CoinGeckoHost,
    endpoint: entry.endpoint,
    httpStatus: entry.httpStatus ?? 200,
    credits: entry.credits ?? 0,
    note: entry.note ?? "replayed from recorded evidence",
  };
}

/** A client that answers from a recorded capture and never touches the network. */
export function replayMarket(record: RecordedMarket): MarketClient {
  return {
    async marketChartRange(coinId: string, fromUnix: number, toUnix: number): Promise<MarketChartResult> {
      if (coinId !== record.coinId) {
        // A different asset was never captured, and inventing samples for it would be
        // fabrication. Fail like the real API does for an unknown coin.
        throw new CoinGeckoError(404, `no recorded samples for ${coinId}`);
      }
      return {
        series: {
          source: "coingecko",
          sourceRef: `coingecko:replay:${record.endpointPath}`,
          assetId: coinId,
          samples: record.samples.map((sample) => ({
            asOfUnix: sample.asOfUnix,
            priceUsdMicros: BigInt(sample.priceUsdMicros),
          })),
          retrievedAtUnix: Math.floor(new Date(record.capturedAtIso).getTime() / 1000),
          granularitySeconds: record.granularitySeconds,
        },
        usage: usage({ endpoint: record.endpointPath, note: "replayed from recorded evidence" }),
        request: {
          host: record.host,
          path: record.endpointPath,
          fromIso: new Date(fromUnix * 1000).toISOString(),
          toIso: new Date(toUnix * 1000).toISOString(),
          samplesReturned: record.samples.length,
        },
      };
    },
    async coinDetails(coinId: string): Promise<CoinDetail> {
      if (coinId !== record.coinId) throw new CoinGeckoError(404, `no recorded detail for ${coinId}`);
      return {
        assetId: coinId,
        marketCapUsd: record.coinDetail.marketCapUsd,
        totalVolumeUsd: record.coinDetail.totalVolumeUsd,
        priceChangePercentage24h: record.coinDetail.priceChangePercentage24h,
        lastUpdated: record.coinDetail.lastUpdated,
        usage: usage({ endpoint: `/coins/${coinId}`, note: "replayed from recorded evidence" }),
      };
    },
  };
}

/** A client that fails every call, for reproducing a valuation exception deterministically. */
export function unavailableMarket(reason: string): MarketClient {
  const fail = async (): Promise<never> => {
    throw new CoinGeckoError(503, reason);
  };
  return { marketChartRange: fail, coinDetails: fail };
}

/** Captures one real window and one real coin-detail response, and records both. */
export async function captureMarketWindow(input: {
  readonly apiKey: string;
  readonly coinId: string;
  readonly fromUnix: number;
  readonly toUnix: number;
  readonly host?: CoinGeckoHost;
}): Promise<RecordedMarket> {
  const host: CoinGeckoHost = input.host ?? "pro-api.coingecko.com";
  const client = new CoinGeckoClient({ apiKey: input.apiKey, host });
  const chart = await client.marketChartRange(input.coinId, input.fromUnix, input.toUnix);
  const detail = await client.coinDetails(input.coinId);
  return {
    capturedAtIso: new Date().toISOString(),
    host,
    coinId: input.coinId,
    requestedWindow: { fromUnix: input.fromUnix, toUnix: input.toUnix },
    endpointPath: chart.request.path,
    granularitySeconds: chart.series.granularitySeconds,
    samples: chart.series.samples.map((sample) => ({
      asOfUnix: sample.asOfUnix,
      priceUsdMicros: sample.priceUsdMicros.toString(),
    })),
    coinDetail: {
      marketCapUsd: detail.marketCapUsd,
      totalVolumeUsd: detail.totalVolumeUsd,
      priceChangePercentage24h: detail.priceChangePercentage24h,
      lastUpdated: detail.lastUpdated,
    },
    liveCapture: chart.usage.httpStatus === 200 && detail.usage.httpStatus === 200,
  };
}

export function writeRecordedMarket(record: RecordedMarket, path: string): void {
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
}

export function readRecordedMarket(path: string): RecordedMarket {
  return JSON.parse(readFileSync(path, "utf8")) as RecordedMarket;
}

/** The real client, as the Worker builds it. */
export function liveMarket(apiKey: string, host: CoinGeckoHost = "pro-api.coingecko.com"): CoinGeckoClient {
  return new CoinGeckoClient({ apiKey, host });
}

