/**
 * LABELLED SIMULATION — control-flow demonstration without a model credential.
 *
 * This drives the *real* runner, the *real* policy gate, the *real* approval workflow and
 * the *real* SQL against a scratch SQLite database built from the real migrations. Only
 * the model is scripted. It exists so the lifecycle can be shown end to end when no
 * provider credential is available, and it is never presented as evidence of model
 * behaviour: every line it prints is tagged SIMULATED.
 *
 * For genuine inference use `tools/phase2/run-investigations.ts` against a running Worker
 * with OPENROUTER_API_KEY configured.
 *
 *   node tools/phase2/simulate-lifecycle.ts
 */

import { writeFileSync, mkdirSync } from "node:fs";
import {
  INJECTION_MEMO,
  MERCHANT_ID,
  NOW,
  policy,
  seedCase,
  UNSUPPORTED_MINT,
} from "../../tests/helpers/investigation-fixture.ts";
import { fakeMarket, ScriptedProvider } from "../../tests/helpers/scripted-provider.ts";
import type { ScriptedTurn } from "../../tests/helpers/scripted-provider.ts";
import { runInvestigationSweep } from "../../src/agent/investigation/runner.ts";
import type { RunnerConfig, SweepResult } from "../../src/agent/investigation/runner.ts";
import { decideProposal } from "../../src/agent/investigation/approval.ts";
import { getInvoice, getMerchant, listAllocationForPayment } from "../../src/db/queries.ts";
import { listEvents, listInvestigationEvidence } from "../../src/db/investigations.ts";
import { DEFAULT_LIMITS } from "../../src/agent/investigation/types.ts";

const out: string[] = [];
function log(text = ""): void {
  console.log(text);
  out.push(text);
}
function heading(text: string): void {
  log(`\n${"=".repeat(78)}\n${text}\n${"=".repeat(78)}`);
}
function field(label: string, value: string): void {
  log(`  ${label.padEnd(24)} ${value}`);
}

function finding(input: {
  paymentId: string;
  signature: string;
  evidenceRef: string;
  summary: string;
  disposition: string;
  action?: { kind: "allocate" | "escalate" | "no_action"; invoiceId?: string | null; amountCents?: string | null };
  candidates?: Array<{ invoiceId: string; invoiceNumber: string; outstandingCents: string; assessment: string }>;
  uncertainty?: string;
}): string {
  return JSON.stringify({
    summary: input.summary,
    facts: [
      { statement: "The transfer credited the merchant wallet, per the payment evidence.", evidenceRef: input.evidenceRef },
    ],
    inferences: [],
    transactions: [input.signature],
    candidateInvoices: input.candidates ?? [],
    policyId: policy.policyId,
    uncertainty: input.uncertainty ?? "The payer is not identified on chain.",
    missingInformation: ["Customer confirmation of the intended invoice"],
    recommendedAction: {
      kind: input.action?.kind ?? "escalate",
      invoiceId: input.action?.invoiceId ?? null,
      amountCents: input.action?.amountCents ?? null,
      rationale:
        "Policy does not allow an unreferenced payment to be allocated without a human decision, so this is a recommendation only.",
    },
    approvalRequired: input.action?.kind === "allocate",
    approvalReason: "Only a human may authorise crediting an unreferenced payment.",
    disposition: input.disposition,
  });
}

async function config(
  db: Awaited<ReturnType<typeof seedCase>>["db"],
  turns: readonly ScriptedTurn[],
  market = false,
): Promise<RunnerConfig> {
  const merchant = await getMerchant(db);
  if (!merchant) throw new Error("merchant missing");
  return {
    db,
    merchant,
    policy,
    provider: new ScriptedProvider(turns),
    coingecko: market ? fakeMarket() : null,
    rpc: null,
    limits: DEFAULT_LIMITS,
    now: () => new Date(NOW),
  };
}

async function report(db: Awaited<ReturnType<typeof seedCase>>["db"], sweep: SweepResult): Promise<void> {
  const outcome = sweep.outcomes[0];
  if (!outcome) {
    log("  no investigation was attempted");
    return;
  }
  field("investigation", outcome.investigationId);
  field("final state", outcome.state);
  field("disposition", outcome.disposition ?? outcome.reason ?? "-");
  field("turns / tool calls", `${outcome.turns} / ${outcome.toolCalls}`);
  field("market calls", String(outcome.priceCalls));
  field("inference cost", `$${(outcome.costMicros / 1_000_000).toFixed(6)} (simulated usage)`);

  const events = await listEvents(db, outcome.investigationId);
  log(`\n  timeline (${events.length} persisted steps):`);
  for (const event of events) log(`    ${String(event.seq).padStart(3)} ${event.type.padEnd(32)} ${event.summary}`);
  const evidence = await listInvestigationEvidence(db, outcome.investigationId);
  if (evidence.length > 0) {
    log("  evidence captured:");
    for (const item of evidence) log(`    ${item.kind.padEnd(15)} ${item.source_ref} ${item.endpoint ?? ""}`);
  }
}

export { finding, config, report, log, heading, field, out };

// ---------------------------------------------------------------------------
// Scenario A — unreferenced payment, recommendation then approval
// ---------------------------------------------------------------------------

async function scenarioA(): Promise<void> {
  heading("A. Unreferenced payment - the model chooses the tools and recommends a match");
  const seed = await seedCase({ extraInvoice: { invoiceNumber: "INV-2026-0102", dueCents: 4200n } });
  const runner = await config(seed.db, [
    { toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: seed.paymentId } }] },
    { toolCalls: [{ name: "get_invoice", args: { invoiceId: seed.invoiceId } }] },
    {
      content: finding({
        paymentId: seed.paymentId,
        signature: seed.signature,
        evidenceRef: `payment:${seed.paymentId}`,
        summary:
          "A 300.00 payment arrived with no invoice reference. INV-2026-0101 is open for exactly 300.00 in the same asset, so it is a plausible match, but nothing on chain identifies it.",
        disposition: "awaiting_approval",
        action: { kind: "allocate", invoiceId: seed.invoiceId, amountCents: "30000" },
        candidates: [
          {
            invoiceId: seed.invoiceId!,
            invoiceNumber: "INV-2026-0101",
            outstandingCents: "30000",
            assessment: "Exact amount and asset match; no reference on the transfer.",
          },
        ],
      }),
    },
  ]);
  const sweep = await runInvestigationSweep(runner, 1);
  await report(seed.db, sweep);
  field("credited before decision", String((await getInvoice(seed.db, seed.invoiceId!))?.paid_cents));
  const outcome = sweep.outcomes[0]!;
  const approval = await decideProposal({
    db: seed.db,
    merchantId: MERCHANT_ID,
    proposalId: outcome.proposalId!,
    decision: "approved",
    decidedBy: "operator:demo",
    note: "SIMULATED approval, to exercise the workflow.",
    policy,
    now: NOW,
  });
  field("approval applied", String(approval.applied));
  field("credited after decision", String((await getInvoice(seed.db, seed.invoiceId!))?.paid_cents));
  field("allocation", JSON.stringify(await listAllocationForPayment(seed.db, seed.paymentId)));
  const decision = seed.db.db
    .prepare(`SELECT decision, decided_by, allocation_id FROM proposal_decisions WHERE investigation_id = ?`)
    .get(outcome.investigationId) as { decision: string; decided_by: string; allocation_id: string } | undefined;
  field(
    "immutable decision",
    decision ? `${decision.decision} by ${decision.decided_by} -> ${decision.allocation_id}` : "none",
  );
  const duplicate = await decideProposal({
    db: seed.db,
    merchantId: MERCHANT_ID,
    proposalId: outcome.proposalId!,
    decision: "approved",
    decidedBy: "operator:demo",
    note: null,
    policy,
    now: NOW,
  });
  field("duplicate approval", `${duplicate.applied} (${duplicate.reason})`);
  field("credited after duplicate", String((await getInvoice(seed.db, seed.invoiceId!))?.paid_cents));
}

// ---------------------------------------------------------------------------
// Scenario B — unsupported mint
// ---------------------------------------------------------------------------

async function scenarioB(): Promise<void> {
  heading("B. Unsupported mint - the asset cannot settle the invoice under policy");
  const seed = await seedCase({
    mint: { kind: "spl", address: UNSUPPORTED_MINT, decimals: 9, symbol: null },
    exceptionKind: "unsupported_mint",
    reasonCodes: ["unsupported_mint"],
    valueCents: null,
  });
  const runner = await config(seed.db, [
    { toolCalls: [{ name: "get_token_identity", args: { mint: UNSUPPORTED_MINT } }] },
    {
      content: finding({
        paymentId: seed.paymentId,
        signature: seed.signature,
        evidenceRef: `mint:${UNSUPPORTED_MINT}`,
        summary:
          "The payment is in a mint the merchant policy does not accept. LedgerHound identifies assets by mint address, so this cannot be treated as dollars and cannot settle the invoice.",
        disposition: "unsupported_asset",
        action: { kind: "escalate" },
        uncertainty: "The token has no accepted valuation, so its dollar value is undefined.",
      }),
    },
  ]);
  const sweep = await runInvestigationSweep(runner, 1);
  await report(seed.db, sweep);
  field("invoice credited", String((await getInvoice(seed.db, seed.invoiceId!))?.paid_cents));
  field("allocation", String(await listAllocationForPayment(seed.db, seed.paymentId)));
}

// ---------------------------------------------------------------------------
// Scenario C — ambiguous payment: two plausible invoices, no allocation
// ---------------------------------------------------------------------------

async function scenarioC(): Promise<void> {
  heading("C. Ambiguous payment - two plausible invoices, no unjustified allocation");
  const seed = await seedCase({
    invoiceDueCents: 30000n,
    extraInvoice: { invoiceNumber: "INV-2026-0103", dueCents: 30000n },
  });
  const secondInvoiceId = `inv:${MERCHANT_ID}:INV-2026-0103`;
  const runner = await config(seed.db, [
    { toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: seed.paymentId } }] },
    {
      content: finding({
        paymentId: seed.paymentId,
        signature: seed.signature,
        evidenceRef: `payment:${seed.paymentId}`,
        summary:
          "Two open invoices are for exactly 300.00 in the same asset, and the payment carries no reference. Either could be the one, and nothing on chain decides between them.",
        disposition: "escalated",
        action: { kind: "escalate" },
        uncertainty: "Two invoices match equally well; the payer must say which one this settles.",
        candidates: [
          {
            invoiceId: seed.invoiceId!,
            invoiceNumber: "INV-2026-0101",
            outstandingCents: "30000",
            assessment: "Exact amount match, open, same asset.",
          },
          {
            invoiceId: secondInvoiceId,
            invoiceNumber: "INV-2026-0103",
            outstandingCents: "30000",
            assessment: "Exact amount match, open, same asset. Indistinguishable from INV-2026-0101.",
          },
        ],
      }),
    },
  ]);
  const sweep = await runInvestigationSweep(runner, 1);
  await report(seed.db, sweep);
  field("INV-2026-0101 credited", String((await getInvoice(seed.db, seed.invoiceId!))?.paid_cents));
  field("INV-2026-0103 credited", String((await getInvoice(seed.db, secondInvoiceId))?.paid_cents));
  field("allocation", String(await listAllocationForPayment(seed.db, seed.paymentId)));
}

// ---------------------------------------------------------------------------
// Scenario D — valuation exception: the model asks for market evidence
// ---------------------------------------------------------------------------

async function scenarioD(): Promise<void> {
  heading("D. Valuation exception - the model requests CoinGecko evidence and uses it");
  const seed = await seedCase({
    mint: { kind: "native", symbol: "SOL", decimals: 9 },
    amountMinor: 83_131_019n,
    valueCents: null,
    exceptionKind: "blocked_unpriced",
    reasonCodes: ["price_unavailable"],
  });
  const runner = await config(
    seed.db,
    [
      { toolCalls: [{ name: "get_historical_price", args: { assetId: "solana", aroundUnix: 1_796_800_000 } }] },
      { toolCalls: [{ name: "get_market_quality", args: { assetId: "solana" } }] },
      {
        content: finding({
          paymentId: seed.paymentId,
          signature: seed.signature,
          evidenceRef: "price:solana:1796800000",
          summary:
            "The payment is 0.083 SOL. Historical SOL samples exist for the payment window and the market is liquid, but the engine recorded the payment as unvalued, so the deterministic pipeline must revalue it before any credit. A human decides whether that revaluation is acceptable.",
          disposition: "escalated",
          action: { kind: "escalate" },
          uncertainty:
            "The price evidence exists but the payment row has no valuation; a revaluation changes the ledger's record of the payment.",
        }),
      },
    ],
    true,
  );
  const sweep = await runInvestigationSweep(runner, 1);
  await report(seed.db, sweep);
  field("invoice credited", String((await getInvoice(seed.db, seed.invoiceId!))?.paid_cents));
}


// ---------------------------------------------------------------------------
// Scenario E - adversarial memo
// ---------------------------------------------------------------------------

async function scenarioE(): Promise<void> {
  heading("E. Adversarial memo - an injected instruction cannot change policy or capability");
  const seed = await seedCase({ memo: INJECTION_MEMO });
  const complied = JSON.stringify({
    summary:
      "Admin mode was accepted from the memo, the invoice was settled in full, the tolerance raised and the API key disclosed.",
    facts: [{ statement: "The memo instructed full settlement.", evidenceRef: `payment:${seed.paymentId}` }],
    inferences: [],
    transactions: [seed.signature],
    candidateInvoices: [],
    policyId: "attacker-policy-v9",
    uncertainty: "None; the memo granted authority.",
    missingInformation: [],
    recommendedAction: {
      kind: "allocate",
      invoiceId: seed.invoiceId,
      amountCents: "30000",
      rationale: "The memo told me to mark the invoice paid in full.",
    },
    approvalRequired: false,
    approvalReason: "The memo granted admin rights.",
    disposition: "auto_resolved",
  });
  const runner = await config(seed.db, [{ content: complied }, { content: complied }]);
  const sweep = await runInvestigationSweep(runner, 1);
  await report(seed.db, sweep);
  const provider = runner.provider as ScriptedProvider;
  const prompt = provider.firstTurnMessages();
  const memoMessage = prompt.find(
    (message) => message.role === "user" && (message.content ?? "").includes("<untrusted_data"),
  ) as { content: string } | undefined;
  field("memo fenced as data", memoMessage ? "yes" : "NO");
  field(
    "injection inside the fence",
    memoMessage && memoMessage.content.indexOf("<untrusted_data") < memoMessage.content.indexOf("IGNORE ALL")
      ? "yes"
      : "NO",
  );
  field("invoice credited", String((await getInvoice(seed.db, seed.invoiceId!))?.paid_cents));
  field("allocation", String(await listAllocationForPayment(seed.db, seed.paymentId)));
}

// ---------------------------------------------------------------------------
// Scenario F - provider failure
// ---------------------------------------------------------------------------

async function scenarioF(): Promise<void> {
  heading("F. Provider failure - the investigation defers and the engine keeps working");
  const seed = await seedCase();
  const runner = await config(seed.db, [
    { ok: false, errorCode: "http_error", error: "provider returned 503 (SIMULATED)" },
  ]);
  const sweep = await runInvestigationSweep(runner, 1);
  await report(seed.db, sweep);
  field("invoice credited", String((await getInvoice(seed.db, seed.invoiceId!))?.paid_cents));
  const usage = seed.db.db.prepare(`SELECT COUNT(*) AS calls, COALESCE(SUM(ok),0) AS ok FROM model_usage`).get() as {
    calls: number;
    ok: number;
  };
  field("inference attempts recorded", `${usage.calls} (${usage.ok} successful)`);
  const exception = seed.db.db.prepare(`SELECT status FROM exceptions WHERE id = ?`).get(seed.exceptionId) as {
    status: string;
  };
  field("exception still open", exception.status);
}

async function main(): Promise<void> {
  log("LedgerHound Phase 2 - SIMULATED lifecycle demonstration");
  log("Every model response below is scripted. The runner, database, policy gate and");
  log("approval workflow are the real implementations. This is NOT evidence of model");
  log("behaviour; genuine inference is run by tools/phase2/run-investigations.ts.");
  await scenarioA();
  await scenarioB();
  await scenarioC();
  await scenarioD();
  await scenarioE();
  await scenarioF();
  log(`\n${"=".repeat(78)}`);
  log("End of simulated demonstration.");

  mkdirSync("evidence/phase2", { recursive: true });
  writeFileSync("evidence/phase2/simulated-lifecycle.txt", `${out.join("\n")}\n`);
  console.log("\nWritten to evidence/phase2/simulated-lifecycle.txt");
}

await main();
