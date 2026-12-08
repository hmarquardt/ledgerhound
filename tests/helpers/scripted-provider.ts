/**
 * Scripted model provider and fake market client for tests.
 *
 * The provider replays a fixed list of responses, so a test can assert exactly what the
 * runner does with a tool request, a malformed finding, an HTTP failure or an empty
 * reply. It records the requests it received, which is how tests prove that the model —
 * not the runner — chose the tools, and that untrusted text arrived fenced.
 */

import type {
  ChatMessage,
  ChatToolCall,
  ModelProvider,
  ModelRequest,
  ModelResponse,
} from "../../src/agent/model/types.ts";
import type { CoinGeckoClient } from "../../src/core/coingecko.ts";

export interface ScriptedTurn {
  readonly content?: string | null;
  readonly toolCalls?: readonly { readonly name: string; readonly args: Record<string, unknown> }[];
  readonly ok?: boolean;
  readonly errorCode?: string | null;
  readonly error?: string | null;
  readonly costMicros?: number;
  readonly costReported?: boolean;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly latencyMs?: number;
}

export interface ScriptedProviderOptions {
  readonly model?: string;
  readonly provider?: string;
  readonly configured?: boolean;
}

export class ScriptedProvider implements ModelProvider {
  readonly provider: string;
  readonly model: string;
  readonly configured: boolean;
  readonly turns: ScriptedTurn[];
  readonly requests: ModelRequest[] = [];
  #index = 0;

  constructor(turns: readonly ScriptedTurn[], options: ScriptedProviderOptions = {}) {
    this.turns = [...turns];
    this.provider = options.provider ?? "scripted";
    this.model = options.model ?? "scripted-investigator-v1";
    this.configured = options.configured ?? true;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    this.requests.push(request);
    const turn = this.turns[this.#index] ?? { content: null };
    this.#index += 1;
    const ok = turn.ok ?? true;
    const toolCalls: ChatToolCall[] = (turn.toolCalls ?? []).map((call, index) => ({
      id: `call_${this.#index}_${index}`,
      name: call.name,
      argumentsJson: JSON.stringify(call.args),
    }));
    return {
      ok,
      provider: this.provider,
      model: this.model,
      content: turn.content ?? null,
      toolCalls,
      finishReason: ok ? (toolCalls.length > 0 ? "tool_calls" : "stop") : "error",
      usage: {
        promptTokens: turn.promptTokens ?? 1200,
        completionTokens: turn.completionTokens ?? 180,
        costMicros: turn.costMicros ?? 900,
        costReported: turn.costReported ?? true,
      },
      latencyMs: turn.latencyMs ?? 400,
      errorCode: ok ? null : (turn.errorCode ?? "http_error"),
      error: ok ? null : (turn.error ?? "provider unavailable"),
    };
  }

  /** The messages the model was given on its first turn. */
  firstTurnMessages(): readonly ChatMessage[] {
    return this.requests[0]?.messages ?? [];
  }

  toolNamesOffered(): string[] {
    return (this.requests[0]?.tools ?? []).map((tool) => tool.name);
  }
}

export interface FakeMarketOptions {
  readonly samples?: ReadonlyArray<{ asOfUnix: number; priceUsdMicros: string }>;
  readonly volumeUsd?: number | null;
  readonly fail?: boolean;
}

/** A minimal CoinGeckoClient stand-in that records what was asked for. */
export function fakeMarket(options: FakeMarketOptions = {}): CoinGeckoClient & { calls: string[] } {
  const calls: string[] = [];
  const samples = options.samples ?? [
    { asOfUnix: 1_796_800_000, priceUsdMicros: "60146021" },
    { asOfUnix: 1_796_799_700, priceUsdMicros: "60019018" },
  ];
  const client = {
    calls,
    async marketChartRange(coinId: string, fromUnix: number, toUnix: number) {
      calls.push(`market_chart/range:${coinId}:${fromUnix}:${toUnix}`);
      if (options.fail) throw new Error("CoinGecko HTTP 429: rate limited");
      return {
        series: {
          source: "coingecko" as const,
          sourceRef: `coingecko:test:/coins/${coinId}/market_chart/range`,
          assetId: coinId,
          samples: samples.map((sample) => ({ asOfUnix: sample.asOfUnix, priceUsdMicros: BigInt(sample.priceUsdMicros) })),
          retrievedAtUnix: 1_796_800_400,
          granularitySeconds: 300,
        },
        usage: { at: "2026-12-10T09:00:00.000Z", host: "api.coingecko.com" as const, endpoint: "/coins/x", httpStatus: 200, credits: 1, note: "ok" },
        request: {
          host: "api.coingecko.com" as const,
          path: `/coins/${coinId}/market_chart/range?vs_currency=usd&from=${fromUnix}&to=${toUnix}`,
          fromIso: "2026-12-10T08:45:00.000Z",
          toIso: "2026-12-10T09:15:00.000Z",
          samplesReturned: samples.length,
        },
      };
    },
    async coinDetails(coinId: string) {
      calls.push(`coinDetails:${coinId}`);
      if (options.fail) throw new Error("CoinGecko HTTP 500: unavailable");
      return {
        assetId: coinId,
        marketCapUsd: 90_000_000_000,
        totalVolumeUsd: options.volumeUsd ?? 2_500_000_000,
        priceChangePercentage24h: -0.21,
        lastUpdated: "2026-12-10T08:59:00.000Z",
        usage: { at: "2026-12-10T09:00:00.000Z", host: "api.coingecko.com" as const, endpoint: "/coins/x", httpStatus: 200, credits: 1, note: "ok" },
      };
    },
  };
  return client as unknown as CoinGeckoClient & { calls: string[] };
}
