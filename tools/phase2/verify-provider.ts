/**
 * Phase 2.1 credential and provider verification.
 *
 * Answers four questions, each from evidence rather than assumption:
 *   1. Is a credential present, and where from? (value never printed; only length + a
 *      truncated SHA-256 fingerprint, so two runs can prove they used the same key)
 *   2. Is the secrets file ignored by Git? (`git check-ignore`, not a claim)
 *   3. Are the candidate models currently available, and what do they declare they can do?
 *   4. Do they *actually* return a tool call and a schema-valid JSON object when asked?
 *
 * Question 4 is the one that matters: a catalogue entry is a vendor promise, and this
 * project records only capabilities it has exercised.
 *
 *   node tools/phase2/verify-provider.ts
 *   node tools/phase2/verify-provider.ts --record      # write evidence/phase2_1/provider-verification.json
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { CANDIDATES, SAFE_DEFAULT_MODEL, candidateIds, roleOf } from "./lib/candidates.ts";
import { gitIgnoreStatus, readLocalSecrets, resolveSecret, secretStatus } from "./lib/dotenv.ts";
import { fetchCatalogue, fetchKeyStatus, openRouter } from "./lib/provider.ts";
import type { ModelCard } from "./lib/provider.ts";
import { FINDING_SCHEMA } from "../../src/agent/model/prompt.ts";
import type { ChatMessage } from "../../src/agent/model/types.ts";

const RECORD = process.argv.includes("--record");
const SECRET_KEYS = ["OPENROUTER_API_KEY", "COINGECKO_API_KEY", "ADMIN_TOKEN", "SOLANA_RPC_URL"];

interface ProbeResult {
  readonly model: string;
  readonly role: string;
  readonly declaresTools: boolean;
  readonly declaresStructuredOutput: boolean;
  readonly declaresTemperature: boolean;
  readonly promptUsdPerMillion: number | null;
  readonly completionUsdPerMillion: number | null;
  readonly contextLength: number | null;
  readonly toolCallReturned: boolean;
  readonly toolCallName: string | null;
  readonly structuredOutputValid: boolean;
  readonly structuredOutputKeys: readonly string[];
  readonly finishReason: string | null;
  readonly latencyMs: number;
  readonly costMicros: number;
  readonly costReported: boolean;
  readonly error: string | null;
}

const PROBE_TOOL = {
  name: "report_capability",
  description: "Report whether this call reached a tool-capable model.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["modelFamily"],
    properties: {
      modelFamily: { type: "string", description: "Your model family name, lower case." },
    },
  },
} as const;

/** Deliberately tiny: the probe measures capability, not cost. */
const PROBE_SCHEMA = {
  name: "capability_probe",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["toolCallingWorks", "schemaHonoured", "note"],
    properties: {
      toolCallingWorks: { type: "boolean" },
      schemaHonoured: { type: "boolean" },
      note: { type: "string" },
    },
  },
} as const;

async function probeModel(apiKey: string, model: string): Promise<Omit<ProbeResult, "declaresTools" | "declaresStructuredOutput" | "declaresTemperature" | "promptUsdPerMillion" | "completionUsdPerMillion" | "contextLength">> {
  const provider = openRouter({ apiKey, model, timeoutMs: 60_000 });
  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        "You are a capability probe. Call the tool report_capability exactly once. When its result arrives, return one JSON object matching the schema. No prose.",
    },
    { role: "user", content: `Run the probe for model ${model}` },
  ];

  const first = await provider.complete({ messages, tools: [PROBE_TOOL], temperature: 0 });
  let costMicros = first.usage.costMicros;
  let latencyMs = first.latencyMs;
  let structuredOutputValid = false;
  let structuredOutputKeys: string[] = [];
  let error = first.error;

  const toolCall = first.toolCalls[0] ?? null;
  if (first.ok && toolCall) {
    const followUp: ChatMessage[] = [
      ...messages,
      { role: "assistant", content: first.content ?? "", toolCalls: [toolCall] },
      {
        role: "tool",
        toolCallId: toolCall.id,
        name: toolCall.name,
        content: JSON.stringify({ ok: true, toolCallingWorks: true, echoed: toolCall.argumentsJson.slice(0, 200) }),
      },
    ];
    const second = await provider.complete({ messages: followUp, tools: [], responseSchema: PROBE_SCHEMA, temperature: 0 });
    costMicros += second.usage.costMicros;
    latencyMs += second.latencyMs;
    if (!second.ok) error = second.error;
    const text = (second.content ?? "").trim();
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      structuredOutputKeys = Object.keys(parsed);
      structuredOutputValid =
        parsed.toolCallingWorks === true &&
        parsed.schemaHonoured === true &&
        Object.keys(parsed).every((key) => ["toolCallingWorks", "schemaHonoured", "note"].includes(key));
      if (!structuredOutputValid) error = `schema not honoured: ${text.slice(0, 200)}`;
    } catch {
      error = `reply was not bare JSON: ${text.slice(0, 200)}`;
    }
  } else if (first.ok) {
    error = "model answered without calling the tool";
  }

  return {
    model,
    role: roleOf(model),
    toolCallReturned: Boolean(first.ok && toolCall),
    toolCallName: toolCall?.name ?? null,
    structuredOutputValid,
    structuredOutputKeys,
    finishReason: first.finishReason,
    latencyMs,
    costMicros,
    costReported: first.usage.costReported,
    error: error ?? null,
  };
}

function priceCard(card: ModelCard): Record<string, unknown> {
  return {
    promptUsdPerMillion: card.promptUsdPerMillion,
    completionUsdPerMillion: card.completionUsdPerMillion,
    contextLength: card.contextLength,
    supportsTools: card.supportsTools,
    supportsStructuredOutputs: card.supportsStructuredOutputs,
    supportsTemperature: card.supportsTemperature,
    supportedParameters: card.supportedParameters,
  };
}


async function main(): Promise<void> {
  console.log("LedgerHound Phase 2.1 - credential and provider verification");
  const local = readLocalSecrets();

  console.log("\nCREDENTIALS (values are never printed)");
  const statuses = SECRET_KEYS.map((key) => secretStatus(key, local));
  for (const status of statuses) {
    console.log(
      `  ${status.key.padEnd(20)} ${status.present ? "present" : "ABSENT"}  source=${status.source.padEnd(11)} len=${String(status.length).padStart(3)} fp=${status.fingerprint ?? "-"}`,
    );
  }

  console.log("\nGIT ISOLATION");
  const git = [".dev.vars", ".env", ".wallets"].map((path) => ({ path, ...gitIgnoreStatus(path) }));
  for (const entry of git) {
    console.log(
      `  ${entry.path.padEnd(10)} ignored=${String(entry.ignored).padEnd(5)} tracked=${String(entry.tracked).padEnd(5)} rule=${entry.rule ?? "-"}`,
    );
  }

  const apiKey = resolveSecret("OPENROUTER_API_KEY", local);
  if (!apiKey) {
    console.error("\nNo OPENROUTER_API_KEY. Nothing else can be verified.");
    process.exitCode = 1;
    return;
  }

  const key = await fetchKeyStatus(apiKey);
  console.log("\nACCOUNT METER");
  console.log(`  limit          ${key.limitUsd === null ? "none" : `$${key.limitUsd.toFixed(2)}`}`);
  console.log(`  usage          $${key.usageUsd.toFixed(6)}`);
  console.log(`  remaining      ${key.remainingUsd === null ? "n/a" : `$${key.remainingUsd.toFixed(2)}`}`);
  console.log(`  free tier      ${key.isFreeTier}`);
  if (key.remainingUsd !== null && key.remainingUsd < 5) {
    console.warn("  WARNING: remaining budget is below the Phase 2.1 aggregate cap of $5.");
  }

  const catalogue = await fetchCatalogue();
  console.log(`\nCATALOGUE (${catalogue.totalModels} models currently listed)`);
  const ids = candidateIds();
  const cards = new Map<string, ModelCard>();
  for (const id of ids) {
    const card = catalogue.models.get(id);
    if (card) cards.set(id, card);
    console.log(
      card
        ? `  ${id.padEnd(34)} prompt=$${card.promptUsdPerMillion.toFixed(3)}/M completion=$${card.completionUsdPerMillion.toFixed(3)}/M tools=${card.supportsTools} structured=${card.supportsStructuredOutputs} temp=${card.supportsTemperature}`
        : `  ${id.padEnd(34)} NOT AVAILABLE in the catalogue`,
    );
  }

  // Phase 2 pinned its default to a model that has since left the catalogue. Recording that
  // explicitly is the point: a pinned model id is a deployment risk, not a safety feature.
  const retiredDefault = "google/gemini-2.0-flash-001";
  const retired = catalogue.models.get(retiredDefault);
  console.log(
    `\n  previously pinned default ${retiredDefault}: ${retired ? "still listed" : "NO LONGER LISTED - the deployment default must change"}`,
  );

  console.log("\nLIVE CAPABILITY PROBES (real calls: one tool round-trip, then one structured reply)");
  const probes: ProbeResult[] = [];
  for (const id of ids) {
    const card = cards.get(id);
    if (!card) continue;
    const probe = await probeModel(apiKey, id);
    const enriched: ProbeResult = {
      ...probe,
      declaresTools: card.supportsTools,
      declaresStructuredOutput: card.supportsStructuredOutputs,
      declaresTemperature: card.supportsTemperature,
      promptUsdPerMillion: card.promptUsdPerMillion,
      completionUsdPerMillion: card.completionUsdPerMillion,
      contextLength: card.contextLength,
    };
    probes.push(enriched);
    console.log(
      `  ${id.padEnd(34)} tool=${String(enriched.toolCallReturned).padEnd(5)} schema=${String(enriched.structuredOutputValid).padEnd(5)} ${String(enriched.latencyMs).padStart(5)}ms $${(enriched.costMicros / 1_000_000).toFixed(6)}${enriched.error ? `  error=${enriched.error}` : ""}`,
    );
  }

  const probeCostMicros = probes.reduce((sum, probe) => sum + probe.costMicros, 0);
  const summary = {
    generatedAt: new Date().toISOString(),
    project: "ledgerhound",
    phase: "2.1",
    purpose: "Credential presence, catalogue capability and exercised tool/structured-output behaviour",
    credentials: statuses,
    gitIsolation: git,
    account: key,
    catalogue: {
      totalModels: catalogue.totalModels,
      candidates: [...cards.entries()].map(([id, card]) => ({ id, ...priceCard(card) })),
      retiredPhase2Default: { id: retiredDefault, stillListed: Boolean(retired) },
      safeDefaultFallback: SAFE_DEFAULT_MODEL,
      candidateRoles: CANDIDATES,
    },
    probes,
    findingSchemaFields: Object.keys((FINDING_SCHEMA as { properties: Record<string, unknown> }).properties),
    probeCostMicros,
  };

  if (RECORD) {
    mkdirSync("evidence/phase2_1", { recursive: true });
    writeFileSync("evidence/phase2_1/provider-verification.json", `${JSON.stringify(summary, null, 2)}\n`);
    console.log("\nrecorded: evidence/phase2_1/provider-verification.json");
  }

  console.log(`\nProbe spend: $${(probeCostMicros / 1_000_000).toFixed(6)}`);
  const failed = probes.filter((probe) => !probe.toolCallReturned || !probe.structuredOutputValid);
  if (failed.length > 0) {
    console.error(
      `\n${failed.length} candidate(s) failed live capability verification: ${failed.map((probe) => probe.model).join(", ")}`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`\nAll ${probes.length} candidates returned a tool call and a schema-valid JSON object.`);
}

await main();

