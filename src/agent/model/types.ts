/**
 * The model boundary.
 *
 * Deliberately narrow: one method that takes a conversation plus the approved tool
 * schemas and returns a normalised response. Everything about a specific provider's
 * wire format — including how it reports cost — stops here, so the investigation
 * runner contains no provider-specific branching.
 */

export interface ChatToolCall {
  readonly id: string;
  readonly name: string;
  /** Raw JSON string exactly as the model produced it; parsed by the caller. */
  readonly argumentsJson: string;
}

export type ChatMessage =
  | { readonly role: "system"; readonly content: string }
  | { readonly role: "user"; readonly content: string }
  | { readonly role: "assistant"; readonly content: string | null; readonly toolCalls?: readonly ChatToolCall[] }
  | {
      readonly role: "tool";
      readonly toolCallId: string;
      readonly name: string;
      readonly content: string;
    };

export interface ToolSchema {
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
}

export interface ModelRequest {
  readonly messages: readonly ChatMessage[];
  readonly tools: readonly ToolSchema[];
  /** When set, the provider is asked to constrain the reply to this JSON Schema. */
  readonly responseSchema?: { readonly name: string; readonly schema: unknown } | null;
  readonly temperature?: number;
  readonly maxOutputTokens?: number;
}

export interface ModelUsage {
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
  /** Micro-USD. Provider-reported when available, otherwise estimated. */
  readonly costMicros: number;
  readonly costReported: boolean;
}

export interface ModelResponse {
  readonly ok: boolean;
  readonly provider: string;
  readonly model: string;
  readonly content: string | null;
  readonly toolCalls: readonly ChatToolCall[];
  readonly finishReason: string | null;
  readonly usage: ModelUsage;
  readonly latencyMs: number;
  /** Machine-readable failure class: timeout | http_error | malformed | not_configured. */
  readonly errorCode: string | null;
  readonly error: string | null;
}

export interface ModelProvider {
  readonly provider: string;
  readonly model: string;
  /** True when a credential is present; the runner defers instead of calling when false. */
  readonly configured: boolean;
  complete(request: ModelRequest): Promise<ModelResponse>;
}
