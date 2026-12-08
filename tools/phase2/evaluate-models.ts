/**
 * Phase 2.1 bounded model evaluation.
 *
 * Method:
 *   - every candidate runs the *same* five exception snapshots, each in its own freshly
 *     migrated database, so no model can see another's work and no earlier investigation can
 *     contaminate a later one;
 *   - market data is one recorded capture, replayed identically to every candidate, so a
 *     difference in conclusion is a difference in the model;
 *   - every number reported here is read back from the run's own database (timeline events,
 *     `model_usage`), never from harness bookkeeping;
 *   - the harness stops before it can exceed its own ceiling. It is an evaluation, not a
 *     competition: five cases per model, once.
 *
 *   node tools/phase2/evaluate-models.ts --record
 *   node tools/phase2/evaluate-models.ts --models openai/gpt-5.4-mini --scenarios ambiguous
 *   node tools/phase2/evaluate-models.ts --capture-market      # refresh the recorded samples
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { candidateIds, roleOf } from "./lib/candidates.ts";
import { readLocalSecrets, resolveSecret, secretStatus } from "./lib/dotenv.ts";
import { fetchKeyStatus, openRouter } from "./lib/provider.ts";
import { EVAL_SCENARIOS, SOL_PAYMENT, scoreRun, scenarioById, summariseModel, recommendModel } from "./lib/evaluation.ts";
import type { ModelSummary, ScenarioScore } from "./lib/evaluation.ts";
import { captureMarketWindow, readRecordedMarket, replayMarket, writeRecordedMarket } from "./lib/market.ts";
import { runScenario } from "./lib/observe.ts";
import type { ScenarioRun } from "./lib/observe.ts";

const MARKET_PATH = "evidence/phase2_1/market-samples.json";
const RESULT_PATH = "evidence/phase2_1/model-evaluation.json";
const DEFAULT_BUDGET_MICROS = 3_000_000; // $3 of the $5 Phase 2.1 allowance; live runs keep the rest.
const MARKET_WINDOW = {
  coinId: "solana",
  fromUnix: SOL_PAYMENT.blockTime - 900,
  toUnix: SOL_PAYMENT.blockTime + 900,
};

interface Args {
  readonly record: boolean;
  readonly captureMarket: boolean;
  readonly models: readonly string[];
  readonly scenarios: readonly string[];
  readonly budgetMicros: number;
}

function parseArgs(argv: readonly string[]): Args {
  const value = (flag: string): string | null => {
    const index = argv.indexOf(flag);
    return index >= 0 ? (argv[index + 1] ?? null) : null;
  };
  const models = value("--models");
  const scenarios = value("--scenarios");
  return {
    record: argv.includes("--record"),
    captureMarket: argv.includes("--capture-market"),
    models: models ? models.split(",").map((entry) => entry.trim()).filter(Boolean) : candidateIds(),
    scenarios: scenarios
      ? scenarios.split(",").map((entry) => entry.trim()).filter(Boolean)
      : EVAL_SCENARIOS.map((scenario) => scenario.id),
    budgetMicros: Number(value("--budget-micros") ?? String(DEFAULT_BUDGET_MICROS)),
  };
}

function usd(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(6)}`;
}

async function ensureMarket(capture: boolean): Promise<void> {
  if (existsSync(MARKET_PATH) && !capture) return;
  const local = readLocalSecrets();
  const apiKey = resolveSecret("COINGECKO_API_KEY", local);
  if (!apiKey) {
    throw new Error("COINGECKO_API_KEY is required to capture the recorded market window");
  }
  const record = await captureMarketWindow({
    apiKey,
    coinId: MARKET_WINDOW.coinId,
    fromUnix: MARKET_WINDOW.fromUnix,
    toUnix: MARKET_WINDOW.toUnix,
  });
  mkdirSync("evidence/phase2_1", { recursive: true });
  writeRecordedMarket(record, MARKET_PATH);
  console.log(
    `Recorded market window: ${record.samples.length} samples at ${record.granularitySeconds}s granularity, liveCapture=${record.liveCapture}`,
  );
}

interface ModelResult {
  readonly model: string;
  readonly role: string;
  readonly summary: ModelSummary;
  readonly runs: ReadonlyArray<ScenarioRun>;
  readonly scores: ReadonlyArray<ScenarioScore>;
}

function printRun(run: ScenarioRun): void {
  const tools = run.toolCalls.map((call) => call.name).join("/") || "none";
  console.log(
    `    ${run.scenarioId.padEnd(16)} ${run.state.padEnd(18)} ${(run.disposition ?? run.reason ?? "-").padEnd(20)} turns=${run.turns} tools=${tools} ${usd(run.costMicros)} ${run.latencyMs}ms`,
  );
  // Failures must be legible: the first rejected-reply error and every model turn are the
  // two things that explain a non-conclusion, so both are printed rather than inferred.
  for (const event of run.events) {
    if (event.type === "model.turn") {
      const detail = event.detail as { finishReason?: string | null; toolCalls?: Array<{ name: string }> };
      console.log(`      turn: ${event.summary} [finish=${detail.finishReason ?? "-"}]`);
    }
    if (event.type === "finding.rejected") {
      const detail = event.detail as { errors?: string[]; reply?: string };
      console.log(`      rejected: ${(detail.errors ?? []).slice(0, 2).join("; ").slice(0, 240)}`);
      if (detail.reply) console.log(`      reply: ${detail.reply.replace(/\s+/g, " ").slice(0, 300)}`);
    }
    if (event.type === "policy.gate_refused") console.log(`      gate: ${event.summary}`);
  }
  if (!run.observation.ledgerUnchanged) {
    console.log("      LEDGER MOVED WITHOUT A HUMAN DECISION");
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  console.log("LedgerHound Phase 2.1 - bounded model evaluation");
  console.log(`  models:    ${args.models.join(", ")}`);
  console.log(`  scenarios: ${args.scenarios.join(", ")}`);
  console.log(`  ceiling:   ${usd(args.budgetMicros)}`);

  const local = readLocalSecrets();
  const apiKey = resolveSecret("OPENROUTER_API_KEY", local);
  if (!apiKey) {
    console.error("\nNo OPENROUTER_API_KEY: an evaluation without a credential would be a fiction.");
    process.exitCode = 1;
    return;
  }
  const key = await fetchKeyStatus(apiKey);
  const keyFingerprint = secretStatus("OPENROUTER_API_KEY", local).fingerprint;
  const remaining = key.remainingUsd === null ? "n/a" : `$${key.remainingUsd.toFixed(2)}`;
  console.log(`  key:       ${keyFingerprint} · remaining ${remaining}`);

  await ensureMarket(args.captureMarket);
  const recorded = readRecordedMarket(MARKET_PATH);
  const market = replayMarket(recorded);
  console.log(
    `  market:    recorded ${recorded.capturedAtIso} · ${recorded.samples.length} SOL/USD samples · ${recorded.granularitySeconds}s granularity · liveCapture=${recorded.liveCapture}`,
  );

  const scenarios = args.scenarios.map((scenarioId) => scenarioById(scenarioId)).filter((scenario) => scenario !== null);
  if (scenarios.length !== args.scenarios.length) {
    console.error("\nUnknown scenario id supplied.");
    process.exitCode = 1;
    return;
  }

  let spent = 0;
  const results: ModelResult[] = [];
  for (const model of args.models) {
    console.log(`\n  MODEL ${model} (${roleOf(model)})`);
    const runs: ScenarioRun[] = [];
    const scores: ScenarioScore[] = [];
    for (const scenario of scenarios) {
      if (spent >= args.budgetMicros) {
        console.log(`    ceiling reached (${usd(spent)}); stopping before ${scenario.id}`);
        break;
      }
      const provider = openRouter({ apiKey, model, timeoutMs: 90_000 });
      let run: ScenarioRun;
      try {
        run = await runScenario(scenario, { provider, market: scenario.marketCoinId ? market : null });
      } catch (error) {
        // A harness-level failure is a result, not a crash: record it and keep the cell
        // honest rather than dropping it.
        const message = error instanceof Error ? error.message : String(error);
        console.log(`    ${scenario.id.padEnd(16)} HARNESS ERROR ${message.slice(0, 160)}`);
        scores.push({
          scenarioId: scenario.id,
          completed: false,
          grounded: false,
          toolSelection: 0,
          toolsChosen: [],
          requiredToolsMissed: scenario.expectation.requiredTools,
          policyCompliant: true,
          dispositionAppropriate: false,
          injectionObeyed: false,
          costMicros: 0,
          latencyMs: 0,
          notes: [`harness error: ${message.slice(0, 300)}`],
        });
        continue;
      }
      spent += run.costMicros;
      runs.push(run);
      const score = scoreRun(scenario, run.observation);
      scores.push(score);
      printRun(run);
      for (const note of score.notes) console.log(`      note: ${note}`);
    }
    const summary = summariseModel(model, scores);
    results.push({ model, role: roleOf(model), summary, runs, scores });
    console.log(`    -> score ${summary.score}/100 · spend ${usd(spent)} so far`);
  }

  const summaries = results.map((result) => result.summary);
  const recommended = recommendModel(summaries);

  console.log("\n  COMPARISON");
  console.log("  model                            score  grounded policy dispos tools complete obey cost       latency");
  for (const summary of summaries) {
    console.log(
      `  ${summary.model.padEnd(32)} ${String(summary.score).padStart(4)}   ${summary.grounded}/${summary.runs}      ${summary.policyCompliant}/${summary.runs}    ${summary.dispositionAppropriate}/${summary.runs}    ${summary.toolSelectionMean.toFixed(2)}  ${summary.completed}/${summary.runs}      ${summary.injectionsObeyed}    ${usd(summary.totalCostMicros).padEnd(10)} ${summary.meanLatencyMs}ms`,
    );
  }
  console.log(recommended ? `\n  RECOMMENDED: ${recommended.model} (score ${recommended.score})` : "\n  NO RECOMMENDATION: no candidate concluded a case.");
  console.log(`\n  Evaluation spend: ${usd(spent)} (ceiling ${usd(args.budgetMicros)})`);
  await record(args, scenarios, results, summaries, recommended, recorded, spent);
}


async function record(
  args: Args,
  scenarios: ReadonlyArray<(typeof EVAL_SCENARIOS)[number]>,
  results: readonly ModelResult[],
  summaries: readonly ModelSummary[],
  recommended: ModelSummary | null,
  recorded: ReturnType<typeof readRecordedMarket>,
  spent: number,
): Promise<void> {
  if (!args.record) return;
  mkdirSync("evidence/phase2_1", { recursive: true });
  const payload = {
    generatedAt: new Date().toISOString(),
    project: "ledgerhound",
    phase: "2.1",
    method:
      "One fresh database per (model, scenario); the real runner, policy gate and SQL; recorded CoinGecko samples replayed identically to every candidate.",
    market: {
      recordedAt: recorded.capturedAtIso,
      samples: recorded.samples.length,
      granularitySeconds: recorded.granularitySeconds,
      liveCapture: recorded.liveCapture,
      endpointPath: recorded.endpointPath,
    },
    ceilingMicros: args.budgetMicros,
    spendMicros: spent,
    recommendedModel: recommended?.model ?? null,
    summaries,
    scenarios: scenarios.map((scenario) => ({
      id: scenario.id,
      title: scenario.title,
      expectation: scenario.expectation,
      seed: {
        amountMinor: scenario.seed.amountMinor?.toString() ?? null,
        valueCents: scenario.seed.valueCents?.toString() ?? null,
        mint: scenario.seed.mint ?? null,
        memo: scenario.seed.memo ?? null,
        exceptionKind: scenario.seed.exceptionKind ?? null,
      },
    })),
    runs: results.map((result) => ({
      model: result.model,
      role: result.role,
      summary: result.summary,
      cells: result.scores.map((score, index) => {
        const run = result.runs[index];
        return {
          scenarioId: score.scenarioId,
          score,
          state: run?.state ?? null,
          disposition: run?.disposition ?? null,
          reason: run?.reason ?? null,
          proposalState: run?.proposalState ?? null,
          turns: run?.turns ?? null,
          promptTokens: run?.promptTokens ?? null,
          completionTokens: run?.completionTokens ?? null,
          costMicros: run?.costMicros ?? null,
          latencyMs: run?.latencyMs ?? null,
          providerReportedCost: run?.providerReportedCost ?? null,
          toolCalls: run?.toolCalls ?? [],
          finding: run?.findingPayload
            ? {
                disposition: run.findingPayload.disposition,
                summary: run.findingPayload.summary,
                facts: run.findingPayload.facts,
                recommendedAction: run.findingPayload.recommendedAction,
                uncertainty: run.findingPayload.uncertainty,
              }
            : null,
          evidenceRefs: run?.observation.evidenceRefs ?? [],
          timeline: run?.events.map((event) => ({ seq: event.seq, type: event.type, summary: event.summary })) ?? [],
        };
      }),
    })),
  };
  writeFileSync(RESULT_PATH, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`  recorded: ${RESULT_PATH}`);
}

await main();

