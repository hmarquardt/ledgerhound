/**
 * The three models under evaluation, chosen by role rather than by name.
 *
 * The constraint is that each candidate must currently exist in OpenRouter's catalogue and
 * declare support for tools *and* structured outputs. `verify-provider.ts` checks both
 * against the live catalogue, so a model that is withdrawn or loses a capability fails
 * verification instead of quietly weakening the comparison.
 */

export interface Candidate {
  readonly id: string;
  readonly role: "inexpensive" | "reliable_tool_calling" | "higher_capability";
  readonly rationale: string;
}

export const CANDIDATES: readonly Candidate[] = [
  {
    id: "deepseek/deepseek-v4.1-flash",
    role: "inexpensive",
    rationale:
      "DeepSeek Flash-class model: the cheapest candidate that still declares tool + structured-output support. Included to find out whether a very cheap model is good enough for evidence-grounded work.",
  },
  {
    id: "openai/gpt-5.4-mini",
    role: "reliable_tool_calling",
    rationale:
      "GPT Mini-class model: the mainstream choice for function calling with a JSON schema, and the price/quality middle of the three.",
  },
  {
    id: "anthropic/claude-sonnet-5.5",
    role: "higher_capability",
    rationale:
      "Claude Sonnet: the higher-capability baseline. If the cheaper models match it on this task, that is a useful finding; if they do not, its answers show what the task actually requires.",
  },
];

/**
 * Used when a deployment has not chosen a model and no evaluation has been run. It is a
 * conservative, widely available tool-calling model, never the cheapest available model.
 */
export const SAFE_DEFAULT_MODEL = "openai/gpt-5.4-mini";

export function candidateIds(): string[] {
  const fromEnv = process.env.PHASE2_EVAL_MODELS;
  if (fromEnv && fromEnv.trim().length > 0) {
    return fromEnv
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  }
  return CANDIDATES.map((candidate) => candidate.id);
}

export function roleOf(modelId: string): string {
  return CANDIDATES.find((candidate) => candidate.id === modelId)?.role ?? "operator_supplied";
}
