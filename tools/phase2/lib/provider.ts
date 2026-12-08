/**
 * OpenRouter catalogue and account queries for the Phase 2.1 validation tooling.
 *
 * Capability is *read from the provider*, not assumed: each candidate's supported
 * parameters are recorded next to the evaluation result, so a model that cannot do
 * structured output is reported as unusable instead of being blamed for a bad finding.
 */

import { OpenRouterProvider } from "../../../src/agent/model/openrouter.ts";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export interface ModelCard {
  readonly id: string;
  /** USD per million prompt tokens, converted from the catalogue's per-token price. */
  readonly promptUsdPerMillion: number;
  readonly completionUsdPerMillion: number;
  readonly contextLength: number;
  readonly supportedParameters: readonly string[];
  readonly supportsTools: boolean;
  readonly supportsStructuredOutputs: boolean;
  readonly supportsTemperature: boolean;
}

export interface Catalogue {
  readonly totalModels: number;
  readonly models: ReadonlyMap<string, ModelCard>;
}

interface RawModel {
  id?: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  supported_parameters?: string[];
}

function perMillion(raw: string | undefined): number {
  const value = Number(raw ?? "0");
  // The catalogue prices are USD per single token.
  return Number.isFinite(value) ? value * 1_000_000 : 0;
}

export async function fetchCatalogue(fetchImpl: typeof fetch = fetch): Promise<Catalogue> {
  const response = await fetchImpl(`${OPENROUTER_BASE_URL}/models`);
  if (!response.ok) throw new Error(`OpenRouter /models returned HTTP ${response.status}`);
  const body = (await response.json()) as { data?: RawModel[] };
  const models = new Map<string, ModelCard>();
  for (const entry of body.data ?? []) {
    if (typeof entry.id !== "string") continue;
    const params = entry.supported_parameters ?? [];
    models.set(entry.id, {
      id: entry.id,
      promptUsdPerMillion: perMillion(entry.pricing?.prompt),
      completionUsdPerMillion: perMillion(entry.pricing?.completion),
      contextLength: entry.context_length ?? 0,
      supportedParameters: params,
      supportsTools: params.includes("tools"),
      supportsStructuredOutputs: params.includes("structured_outputs") || params.includes("response_format"),
      supportsTemperature: params.includes("temperature"),
    });
  }
  return { totalModels: models.size, models };
}

export interface KeyStatus {
  /** Account spend limit in USD, when one is configured. */
  readonly limitUsd: number | null;
  readonly usageUsd: number;
  readonly remainingUsd: number | null;
  readonly isFreeTier: boolean;
}

/** Reads the account meter. The `label` field (a masked key) is deliberately discarded. */
export async function fetchKeyStatus(apiKey: string, fetchImpl: typeof fetch = fetch): Promise<KeyStatus> {
  const response = await fetchImpl(`${OPENROUTER_BASE_URL}/key`, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`OpenRouter /key returned HTTP ${response.status}`);
  const parsed = JSON.parse(text) as {
    data?: { limit?: number | null; usage?: number; limit_remaining?: number | null; is_free_tier?: boolean };
  };
  const data = parsed.data ?? {};
  return {
    limitUsd: typeof data.limit === "number" ? data.limit : null,
    usageUsd: typeof data.usage === "number" ? data.usage : 0,
    remainingUsd: typeof data.limit_remaining === "number" ? data.limit_remaining : null,
    isFreeTier: data.is_free_tier === true,
  };
}

export interface ProviderOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * The production client, configured exactly as the Worker configures it. Nothing here
 * relaxes a limit: the only difference from the deployment is which model id is passed.
 */
export function openRouter(options: ProviderOptions): OpenRouterProvider {
  return new OpenRouterProvider({
    apiKey: options.apiKey,
    model: options.model,
    baseUrl: OPENROUTER_BASE_URL,
    providerName: "openrouter",
    timeoutMs: options.timeoutMs ?? 45_000,
    fetchImpl: options.fetchImpl,
  });
}
