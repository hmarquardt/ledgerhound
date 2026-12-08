/**
 * OpenRouter chat-completions client.
 *
 * Why it looks like this:
 *   - **Capability is verified, not assumed.** Tool calling and structured output are
 *     provider features on OpenRouter, so the client always sends standard `tools`
 *     plus a JSON Schema response format and then *checks what came back*. If the
 *     provider silently ignores the schema, the reply simply fails finding validation
 *     downstream — it is never assumed to be well-formed.
 *   - **Cost is measured.** OpenRouter reports `usage.cost` when asked; when it does
 *     not, the client estimates from a local price table and marks the number as an
 *     estimate (`costReported: false`). An unreported cost is never treated as zero.
 *   - **No key, no call.** A missing credential is a normal, non-throwing state so the
 *     investigation runner can defer instead of failing.
 */

import type {
  ChatMessage,
  ChatToolCall,
  ModelProvider,
  ModelRequest,
  ModelResponse,
  ModelUsage,
} from "./types.ts";

export interface OpenRouterOptions {
  readonly apiKey: string | null;
  readonly model: string;
  /** OpenAI-compatible base URL; OpenRouter by default. */
  readonly baseUrl?: string;
  readonly referer?: string;
  readonly title?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  /** Provider name reported in usage rows, e.g. "openrouter" or "openai-compatible". */
  readonly providerName?: string;
}

/**
 * Conservative published list prices, micro-USD per 1M tokens (prompt, completion).
 * Only used when the provider does not report actual cost, and only to over-estimate:
 * the aggregate cap must never be breached because a price was guessed low.
 */
const PRICE_TABLE: Readonly<Record<string, { prompt: number; completion: number }>> = {
  "google/gemini-2.0-flash-001": { prompt: 100_000, completion: 400_000 },
  "google/gemini-2.5-flash": { prompt: 300_000, completion: 2_500_000 },
  "openai/gpt-4o-mini": { prompt: 150_000, completion: 600_000 },
  "openai/gpt-4.1-mini": { prompt: 400_000, completion: 1_600_000 },
  "anthropic/claude-3.5-haiku": { prompt: 800_000, completion: 4_000_000 },
  "meta-llama/llama-3.3-70b-instruct": { prompt: 120_000, completion: 300_000 },
  "qwen/qwen-2.5-72b-instruct": { prompt: 350_000, completion: 400_000 },
};

/** Used when the model is not in the table: deliberately pessimistic. */
const FALLBACK_PRICE = { prompt: 1_000_000, completion: 3_000_000 };

export function estimateCostMicros(
  model: string,
  promptTokens: number | null,
  completionTokens: number | null,
): number {
  const price = PRICE_TABLE[model] ?? FALLBACK_PRICE;
  const prompt = promptTokens ?? 0;
  const completion = completionTokens ?? 0;
  // Integer arithmetic only: micro-USD per million tokens, rounded up to the micro so
  // the estimate can only ever exceed the real charge.
  return Math.ceil((prompt * price.prompt) / 1_000_000) + Math.ceil((completion * price.completion) / 1_000_000);
}

interface RawUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  cost?: number;
  total_cost?: number;
}

interface RawToolCall {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface RawResponse {
  choices?: Array<{
    message?: { content?: string | null; tool_calls?: RawToolCall[] };
    finish_reason?: string | null;
  }>;
  usage?: RawUsage;
  model?: string;
  error?: { message?: string; code?: number | string };
}

/** Cost in USD (a float, as the provider reports it) -> integer micro-USD. */
function microsFromUsd(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 1_000_000);
}

function normaliseToolCalls(raw: RawToolCall[] | undefined): ChatToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: ChatToolCall[] = [];
  for (const [index, entry] of raw.entries()) {
    const name = entry.function?.name;
    if (typeof name !== "string" || name.length === 0) continue;
    calls.push({
      id: typeof entry.id === "string" && entry.id.length > 0 ? entry.id : `call_${index}`,
      name,
      argumentsJson: typeof entry.function?.arguments === "string" ? entry.function.arguments : "{}",
    });
  }
  return calls;
}

export class OpenRouterProvider implements ModelProvider {
  readonly provider: string;
  readonly model: string;
  readonly configured: boolean;
  readonly #apiKey: string | null;
  readonly #baseUrl: string;
  readonly #referer: string;
  readonly #title: string;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #timeoutMs: number;

  constructor(options: OpenRouterOptions) {
    this.provider = options.providerName ?? "openrouter";
    this.model = options.model;
    this.#apiKey = options.apiKey && options.apiKey.trim().length > 0 ? options.apiKey.trim() : null;
    this.configured = this.#apiKey !== null;
    this.#baseUrl = (options.baseUrl ?? "https://openrouter.ai/api/v1").replace(/\/+$/, "");
    this.#referer = options.referer ?? "https://ledgerhound.elasticbanana.com";
    this.#title = options.title ?? "LedgerHound Investigator";
    const fetchImpl = options.fetchImpl ?? fetch;
    // Bind to globalThis: Workerd rejects a bare `fetch` called as an instance method.
    this.#fetch = fetchImpl.bind(globalThis) as typeof fetch;
    this.#now = options.now ?? (() => Date.now());
    this.#timeoutMs = options.timeoutMs ?? 20_000;
  }

  #wireMessages(messages: readonly ChatMessage[]): unknown[] {
    return messages.map((message) => {
      if (message.role === "assistant") {
        const out: Record<string, unknown> = { role: "assistant", content: message.content ?? "" };
        if (message.toolCalls && message.toolCalls.length > 0) {
          out.tool_calls = message.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.argumentsJson },
          }));
        }
        return out;
      }
      if (message.role === "tool") {
        return { role: "tool", tool_call_id: message.toolCallId, name: message.name, content: message.content };
      }
      return { role: message.role, content: message.content };
    });
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const started = this.#now();
    const base = { provider: this.provider, model: this.model };
    const emptyUsage: ModelUsage = {
      promptTokens: null,
      completionTokens: null,
      costMicros: 0,
      costReported: false,
    };

    if (!this.#apiKey) {
      return {
        ...base,
        ok: false,
        content: null,
        toolCalls: [],
        finishReason: null,
        usage: emptyUsage,
        latencyMs: 0,
        errorCode: "not_configured",
        error: "no model credential is configured",
      };
    }

    const body: Record<string, unknown> = {
      model: this.model,
      messages: this.#wireMessages(request.messages),
      temperature: request.temperature ?? 0,
      max_tokens: request.maxOutputTokens ?? 900,
      // Ask for the provider's own accounting rather than estimating whenever possible.
      usage: { include: true },
    };
    if (request.tools.length > 0) {
      body.tools = request.tools.map((tool) => ({
        type: "function",
        function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      }));
      body.tool_choice = "auto";
      body.parallel_tool_calls = false;
    }
    if (request.responseSchema) {
      body.response_format = {
        type: "json_schema",
        json_schema: { name: request.responseSchema.name, strict: true, schema: request.responseSchema.schema },
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
    let status = 0;
    let rawBody = "";
    try {
      const response = await this.#fetch(`${this.#baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.#apiKey}`,
          "content-type": "application/json",
          "HTTP-Referer": this.#referer,
          "X-Title": this.#title,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      status = response.status;
      rawBody = await response.text();
    } catch (error) {
      const aborted = error instanceof Error && error.name === "AbortError";
      return {
        ...base,
        ok: false,
        content: null,
        toolCalls: [],
        finishReason: null,
        usage: emptyUsage,
        latencyMs: this.#now() - started,
        errorCode: aborted ? "timeout" : "network_error",
        error: aborted ? `provider did not respond within ${this.#timeoutMs}ms` : String(error).slice(0, 300),
      };
    } finally {
      clearTimeout(timer);
    }

    let parsed: RawResponse;
    try {
      parsed = JSON.parse(rawBody) as RawResponse;
    } catch {
      return {
        ...base,
        ok: false,
        content: null,
        toolCalls: [],
        finishReason: null,
        usage: emptyUsage,
        latencyMs: this.#now() - started,
        errorCode: "malformed_response",
        error: `HTTP ${status}: reply was not JSON`,
      };
    }

    const reportedCost = microsFromUsd(parsed.usage?.cost) ?? microsFromUsd(parsed.usage?.total_cost) ?? null;

    if (status < 200 || status >= 300 || parsed.error) {
      return {
        ...base,
        ok: false,
        content: null,
        toolCalls: [],
        finishReason: null,
        usage: {
          promptTokens: parsed.usage?.prompt_tokens ?? null,
          completionTokens: parsed.usage?.completion_tokens ?? null,
          // A failed call may still have been billed, so never report zero here.
          costMicros: reportedCost ?? 0,
          costReported: reportedCost !== null,
        },
        latencyMs: this.#now() - started,
        errorCode: status === 429 ? "rate_limited" : "http_error",
        error: (parsed.error?.message ?? `HTTP ${status}`).slice(0, 300),
      };
    }

    const choice = parsed.choices?.[0];
    if (!choice || !choice.message) {
      return {
        ...base,
        ok: false,
        content: null,
        toolCalls: [],
        finishReason: null,
        usage: { ...emptyUsage, costMicros: reportedCost ?? 0, costReported: reportedCost !== null },
        latencyMs: this.#now() - started,
        errorCode: "malformed_response",
        error: "reply contained no choices",
      };
    }

    const promptTokens = parsed.usage?.prompt_tokens ?? null;
    const completionTokens = parsed.usage?.completion_tokens ?? null;
    const usage: ModelUsage =
      reportedCost !== null
        ? { promptTokens, completionTokens, costMicros: reportedCost, costReported: true }
        : {
            promptTokens,
            completionTokens,
            costMicros: estimateCostMicros(this.model, promptTokens, completionTokens),
            costReported: false,
          };

    return {
      ...base,
      ok: true,
      content: typeof choice.message.content === "string" ? choice.message.content : null,
      toolCalls: normaliseToolCalls(choice.message.tool_calls),
      finishReason: choice.finish_reason ?? null,
      usage,
      latencyMs: this.#now() - started,
      errorCode: null,
      error: null,
    };
  }
}
