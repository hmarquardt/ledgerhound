/**
 * Runs autonomous investigations against a live LedgerHound Worker and prints the trace.
 *
 * This is the genuine path: the Worker holds the model credential, selects the tools
 * itself and writes the timeline. The tool here only triggers the pass and reads back
 * what was persisted, so a trace printed by this script is evidence, not a re-enactment.
 *
 *   node tools/phase2/run-investigations.ts --check
 *   node tools/phase2/run-investigations.ts --max 2 --record
 *   node tools/phase2/run-investigations.ts --decide approved --investigation <id> --by "Hank"
 *
 * Environment: LEDGERHOUND_BASE_URL, LEDGERHOUND_ADMIN_TOKEN.
 */

import { mkdirSync, writeFileSync } from "node:fs";

const BASE = process.env.LEDGERHOUND_BASE_URL ?? "http://127.0.0.1:8788";
const TOKEN = process.env.LEDGERHOUND_ADMIN_TOKEN ?? "dev-local-admin-token-please-rotate";

interface Args {
  readonly out: string;
  readonly check: boolean;
  readonly max: number;
  readonly record: boolean;
  readonly decide: "approved" | "rejected" | null;
  readonly investigation: string | null;
  readonly by: string | null;
  readonly note: string | null;
  readonly listOnly: boolean;
}

function parseArgs(argv: readonly string[]): Args {
  const value = (flag: string): string | null => {
    const index = argv.indexOf(flag);
    return index >= 0 ? (argv[index + 1] ?? null) : null;
  };
  const decision = value("--decide");
  return {
    out: value("--out") ?? "evidence/phase2",
    check: argv.includes("--check"),
    max: Number(value("--max") ?? "2"),
    record: argv.includes("--record"),
    decide: decision === "approved" || decision === "rejected" ? decision : null,
    investigation: value("--investigation"),
    by: value("--by"),
    note: value("--note"),
    listOnly: argv.includes("--list"),
  };
}

async function api(path: string, init: RequestInit = {}): Promise<{ status: number; body: unknown; text: string }> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    body = null;
  }
  return { status: response.status, body, text };
}

function line(label: string, value: string): void {
  console.log(`  ${label.padEnd(22)} ${value}`);
}

interface InvestigationSummary {
  readonly id: string;
  readonly state: string;
  readonly exceptionId: string;
  readonly turnsUsed: number;
  readonly toolCallsUsed: number;
  readonly priceCallsUsed: number;
  readonly costMicros: number;
  readonly disposition: string | null;
  readonly deferReason: string | null;
  readonly error: string | null;
}

async function printTrace(investigationId: string, record: boolean, outDir = "evidence/phase2"): Promise<Record<string, unknown> | null> {
  const response = await api(`/api/investigations/${encodeURIComponent(investigationId)}.json`);
  if (response.status !== 200 || response.body === null) {
    console.log(`  could not read trace for ${investigationId} (HTTP ${response.status})`);
    return null;
  }
  const trace = response.body as {
    investigation: Record<string, unknown>;
    events: Array<{ seq: number; at: string; type: string; summary: string; detail_json: string }>;
    evidence: Array<{ kind: string; source_ref: string; endpoint: string | null; as_of_unix: number | null }>;
    finding: { payload: Record<string, unknown> } | null;
    proposal: Record<string, unknown> | null;
    decisions: Array<Record<string, unknown>>;
  };

  console.log(`\n  TIMELINE (${trace.events.length} persisted steps)`);
  for (const event of trace.events) {
    console.log(`   ${String(event.seq).padStart(3)} ${event.at}  ${event.type.padEnd(30)} ${event.summary}`);
  }

  if (trace.evidence.length > 0) {
    console.log("\n  EVIDENCE GATHERED");
    for (const item of trace.evidence) {
      console.log(`   ${item.kind.padEnd(16)} ${item.source_ref} ${item.endpoint ?? ""}`);
    }
  }

  if (trace.finding) {
    const payload = trace.finding.payload;
    console.log("\n  FINDING");
    line("disposition", String(payload.disposition));
    line("summary", String(payload.summary).slice(0, 220));
    const recommended = payload.recommendedAction as { kind: string; invoiceId: string | null; amountCents: string | null };
    line("recommended", `${recommended.kind} ${recommended.invoiceId ?? ""} ${recommended.amountCents ?? ""}`.trim());
    line("approval required", String(payload.approvalRequired));
    const facts = (payload.facts ?? []) as Array<{ statement: string; evidenceRef: string }>;
    for (const fact of facts.slice(0, 4)) console.log(`   fact: ${fact.statement.slice(0, 120)} [${fact.evidenceRef}]`);
  }

  if (trace.proposal) {
    console.log("\n  PROPOSAL");
    line("state", String(trace.proposal.state));
    line("kind", String(trace.proposal.kind));
    line("amount cents", String(trace.proposal.amount_cents));
    line("decided by", String(trace.proposal.decided_by ?? "—"));
    line("allocation", String(trace.proposal.applied_allocation_id ?? "—"));
  }

  if (record) {
    mkdirSync(outDir, { recursive: true });
    const safe = investigationId.replace(/[^A-Za-z0-9._-]+/g, "_");
    writeFileSync(`${outDir}/trace-${safe}.json`, JSON.stringify(trace, null, 2));
    console.log(`\n  recorded: ${outDir}/trace-${safe}.json`);
  }

  return trace as unknown as Record<string, unknown>;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  console.log(`LedgerHound Phase 2 investigator - ${BASE}`);

  const status = await api("/api/investigations-json");
  if (status.status !== 200) {
    console.error(`Cannot reach the Worker (HTTP ${status.status}). Start it with:\n  npx wrangler dev --local --port 8788`);
    process.exitCode = 1;
    return;
  }
  const state = status.body as {
    model: string;
    providerConfigured: boolean;
    inference: { calls: number; failures: number; costMicros: number; reportedCalls: number };
    investigations: InvestigationSummary[];
  };

  console.log("\nPROVIDER");
  line("model", state.model);
  line("credential configured", state.providerConfigured ? "yes" : "NO - investigations will defer, not fail");
  line("inference calls", String(state.inference.calls));
  line("failures", String(state.inference.failures));
  line(
    "inference spend",
    `$${(state.inference.costMicros / 1_000_000).toFixed(6)} (${state.inference.reportedCalls} provider-reported)`,
  );

  if (args.check) {
    console.log("\n--check only: nothing was run.\n");
    return;
  }

  if (args.decide) {
    if (!args.investigation) {
      console.error("\n--decide needs --investigation <id>");
      process.exitCode = 1;
      return;
    }
    const trace = await api(`/api/investigations/${encodeURIComponent(args.investigation)}.json`);
    const proposalId = (trace.body as { proposal?: { id?: string } } | null)?.proposal?.id;
    if (!proposalId) {
      console.error("\nNo proposal exists for that investigation.");
      process.exitCode = 1;
      return;
    }
    const form = new URLSearchParams({
      decision: args.decide,
      decidedBy: args.by ?? "operator",
      note: args.note ?? "",
    });
    const response = await fetch(`${BASE}/investigations/${encodeURIComponent(args.investigation)}/decision`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      redirect: "manual",
    });
    console.log(`\nDECISION ${args.decide} -> HTTP ${response.status}`);
    if (response.status >= 400) console.log(`  ${(await response.text()).slice(0, 400)}`);
    await printTrace(args.investigation, args.record, args.out);
    return;
  }

  if (args.listOnly) {
    console.log(`\n${state.investigations.length} investigation(s):`);
    for (const item of state.investigations) {
      console.log(`  ${item.state.padEnd(24)} ${item.id} ${item.disposition ?? item.deferReason ?? ""}`);
    }
    return;
  }

  console.log(`\nRUN: autonomous pass, at most ${args.max} investigation(s), no prompt supplied`);
  const run = await api("/api/investigations/run", { method: "POST" });
  const sweep = run.body as { enqueued: number; reaped: number; attempted: number } | null;
  if (sweep) {
    line("queued", String(sweep.enqueued));
    line("recovered", String(sweep.reaped));
    line("attempted", String(sweep.attempted));
  } else {
    console.log(`  run returned HTTP ${run.status}: ${run.text.slice(0, 200)}`);
  }

  const after = await api("/api/investigations-json");
  const investigations =
    ((after.body as { investigations?: InvestigationSummary[] } | null)?.investigations ?? []).slice(0, args.max);
  for (const investigation of investigations) {
    console.log("\n============================================================");
    line("investigation", investigation.id);
    line("state", investigation.state);
    line("turns", String(investigation.turnsUsed));
    line("tool calls", String(investigation.toolCallsUsed));
    line("market calls", String(investigation.priceCallsUsed));
    line("cost", `$${(investigation.costMicros / 1_000_000).toFixed(6)}`);
    line("disposition", investigation.disposition ?? investigation.deferReason ?? investigation.error ?? "-");
    await printTrace(investigation.id, args.record, args.out);
  }

  const final = await api("/api/investigations-json");
  const inference = (final.body as { inference?: { costMicros: number } } | null)?.inference;
  console.log(`\nTOTAL Phase 2 inference spend: $${((inference?.costMicros ?? 0) / 1_000_000).toFixed(6)}`);
}

await main();
