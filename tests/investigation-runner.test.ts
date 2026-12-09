/**
 * The autonomous loop, driven end to end.
 *
 * The provider is scripted, so these tests prove *control flow*: that the model's tool
 * choice is what gets executed, that budgets stop the loop, that failures leave the
 * engine untouched, and that nothing reaches the ledger without a human decision.
 * Genuine inference is exercised separately by `tools/phase2/run-investigations.ts`.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { INJECTION_MEMO, MERCHANT_ID, NOW, seedCase, TEST_MINT } from "./helpers/investigation-fixture.ts";
import { ScriptedProvider, fakeMarket } from "./helpers/scripted-provider.ts";
import type { ScriptedTurn } from "./helpers/scripted-provider.ts";
import { runInvestigationSweep, executeInvestigation, enqueueForOpenExceptions } from "../src/agent/investigation/runner.ts";
import type { RunnerConfig } from "../src/agent/investigation/runner.ts";
import { claimInvestigation, listEvents, getInvestigation, listInvestigations } from "../src/db/investigations.ts";
import { invokeTool } from "../src/agent/tools.ts";
import { getMerchant, getInvoice, listAllocationForPayment } from "../src/db/queries.ts";
import { decideProposal } from "../src/agent/investigation/approval.ts";
import { policy as fixturePolicy } from "./helpers/investigation-fixture.ts";
import type { SqliteD1 } from "./helpers/sqlite-d1.ts";
import type { InvestigationLimits } from "../src/agent/investigation/types.ts";
import { DEFAULT_LIMITS } from "../src/agent/investigation/types.ts";

async function buildConfig(
  db: SqliteD1,
  turns: readonly ScriptedTurn[],
  options: { market?: boolean; limits?: Partial<InvestigationLimits>; providerConfigured?: boolean } = {},
): Promise<RunnerConfig & { provider: ScriptedProvider; coingecko: ReturnType<typeof fakeMarket> | null }> {
  const merchant = await getMerchant(db);
  assert.ok(merchant);
  return {
    db,
    merchant,
    policy: fixturePolicy,
    provider: new ScriptedProvider(turns, { configured: options.providerConfigured ?? true }),
    coingecko: options.market ? fakeMarket() : null,
    rpc: null,
    limits: { ...DEFAULT_LIMITS, ...(options.limits ?? {}) },
    now: () => new Date(NOW),
  };
}

function findingFixture(input: {
  paymentId: string;
  signature: string;
  policyId: string;
  evidenceRef: string;
  disposition?: string;
  recommended?: { kind: "allocate" | "escalate" | "no_action"; invoiceId?: string | null; amountCents?: string | null };
  summary?: string;
}): string {
  return JSON.stringify({
    summary:
      input.summary ??
      "A payment of 300.00 arrived with no invoice reference. One open invoice is within the policy window, but nothing on chain ties the payment to it.",
    facts: [
      {
        statement: "The transaction credited the merchant wallet with no Solana Pay reference attached.",
        evidenceRef: input.evidenceRef,
      },
    ],
    inferences: [],
    transactions: [input.signature],
    candidateInvoices: [],
    policyId: input.policyId,
    uncertainty: "The payer identity is not established, so the match cannot be proven from chain data alone.",
    missingInformation: ["Customer confirmation of which invoice this payment settles"],
    recommendedAction: {
      kind: input.recommended?.kind ?? "escalate",
      invoiceId: input.recommended?.invoiceId ?? null,
      amountCents: input.recommended?.amountCents ?? null,
      rationale:
        "Nothing on chain identifies the invoice, and the policy forbids allocating an unreferenced payment without human confirmation.",
    },
    approvalRequired: true,
    approvalReason: "Allocating an unreferenced payment to an invoice is a human decision under this policy.",
    disposition: input.disposition ?? "awaiting_approval",
  });
}

function findingsTurns(seed: { paymentId: string; signature: string; invoiceId: string | null }): ScriptedTurn[] {
  return [
    {
      toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: seed.paymentId } }],
    },
    {
      toolCalls: [{ name: "get_invoice", args: { invoiceId: seed.invoiceId } }],
    },
    {
      content: findingFixture({
        paymentId: seed.paymentId,
        signature: seed.signature,
        policyId: fixturePolicy.policyId,
        evidenceRef: `payment:${seed.paymentId}`,
        disposition: "awaiting_approval",
        recommended: {
          kind: "allocate",
          invoiceId: seed.invoiceId,
          amountCents: "30000",
        },
      }),
    },
  ];
}

test("an autonomous sweep discovers an exception, the model picks tools, and the case reaches human approval", async () => {
  const seed = await seedCase();
  const config = await buildConfig(seed.db, findingsTurns(seed), { market: true });

  const sweep = await runInvestigationSweep(config, 2);
  assert.equal(sweep.enqueued, 1, "the open exception was queued without any human prompt");
  assert.equal(sweep.outcomes.length, 1);
  const result = sweep.outcomes[0]!;
  assert.equal(result.state, "awaiting_approval");
  assert.equal(result.turns, 3);
  assert.equal(result.toolCalls, 2);
  assert.ok(result.proposalId);

  // The model chose the tools: the provider was offered the whole registry.
  const provider = config.provider;
  assert.deepEqual(
    provider.requests[0]!.tools.map((tool) => tool.name).sort(),
    ["evaluate_settlement_policy", "find_candidate_invoices", "get_customer", "get_historical_price", "get_invoice", "get_market_quality", "get_token_identity", "get_transaction_evidence", "inspect_exception", "propose_reconciliation", "request_human_review"],
  );

  // The timeline is composed of what actually happened, in order.
  const events = await listEvents(seed.db, result.investigationId);
  const types = events.map((event) => event.type);
  assert.ok(types.includes("investigation.enqueued"));
  assert.ok(types.includes("investigation.claimed"));
  assert.ok(types.includes("investigation.context"));
  assert.ok(types.filter((type) => type === "tool.called").length === 2);
  assert.ok(types.includes("finding.validated"));
  assert.ok(types.includes("policy.gate_passed"));
  assert.ok(types.includes("proposal.awaiting_approval"));

  // Nothing was credited: the money is still parked.
  const invoice = await getInvoice(seed.db, seed.invoiceId!);
  assert.equal(invoice?.paid_cents, 0, "the agent cannot move money");
  assert.equal(invoice?.status, "open");

  // A human approves, and only then does the ledger move.
  const approval = await decideProposal({
    db: seed.db,
    merchantId: MERCHANT_ID,
    proposalId: result.proposalId!,
    decision: "approved",
    decidedBy: "operator:hank",
    note: "Confirmed with the customer by email.",
    policy: fixturePolicy,
    now: NOW,
  });
  assert.equal(approval.ok, true, approval.reason);
  assert.equal(approval.applied, true);

  const paid = await getInvoice(seed.db, seed.invoiceId!);
  assert.equal(paid?.paid_cents, 30000);
  assert.equal(paid?.status, "paid");
  const allocation = await listAllocationForPayment(seed.db, seed.paymentId);
  assert.equal(allocation?.amount_cents, 30000);

  const journal = seed.db.db
    .prepare(`SELECT action, detail_json FROM journal WHERE entity_id = ? ORDER BY seq`)
    .all(seed.paymentId) as Array<{ action: string; detail_json: string }>;
  const approvalEntry = journal.find((row) => row.action === "payment.human_approved_allocation");
  assert.ok(approvalEntry, "the approval has its own journal entry");
  assert.match(approvalEntry!.detail_json, /operator:hank/);

  // The decision record is immutable and names the operator and the policy.
  const decision = seed.db.db
    .prepare(`SELECT decision, decided_by, policy_id FROM proposal_decisions WHERE proposal_id = ?`)
    .get(result.proposalId!) as { decision: string; decided_by: string; policy_id: string };
  assert.equal(decision.decision, "approved");
  assert.equal(decision.decided_by, "operator:hank");
  assert.equal(decision.policy_id, fixturePolicy.policyId);

  // A duplicate approval changes nothing.
  const duplicate = await decideProposal({
    db: seed.db,
    merchantId: MERCHANT_ID,
    proposalId: result.proposalId!,
    decision: "approved",
    decidedBy: "operator:hank",
    note: null,
    policy: fixturePolicy,
    now: NOW,
  });
  assert.equal(duplicate.applied, false);
  assert.equal(duplicate.reason, "already_decided");
  const afterDuplicate = await getInvoice(seed.db, seed.invoiceId!);
  assert.equal(afterDuplicate?.paid_cents, 30000, "a second approval cannot double-credit");
});

test("a provider failure defers the investigation and leaves the ledger untouched", async () => {
  const seed = await seedCase();
  const config = await buildConfig(seed.db, [
    { ok: false, errorCode: "http_error", error: "provider returned 503" },
  ]);

  const sweep = await runInvestigationSweep(config, 1);
  const result = sweep.outcomes[0]!;
  assert.equal(result.state, "deferred");
  assert.match(result.reason ?? "", /provider_failure/);

  const invoice = await getInvoice(seed.db, seed.invoiceId!);
  assert.equal(invoice?.paid_cents, 0);
  const allocation = await listAllocationForPayment(seed.db, seed.paymentId);
  assert.equal(allocation, null);

  // The failure is recorded as usage, so the spend is visible rather than invisible.
  const usage = seed.db.db.prepare(`SELECT COUNT(*) AS c, SUM(ok) AS ok FROM model_usage`).get() as { c: number; ok: number };
  assert.equal(usage.c, 1);
  assert.equal(usage.ok, 0);

  // The exception is still open and actionable for a human.
  const exception = seed.db.db.prepare(`SELECT status FROM exceptions WHERE id = ?`).get(seed.exceptionId) as { status: string };
  assert.equal(exception.status, "open");
});

test("a model that cites evidence nobody gathered is rejected, not trusted", async () => {
  const seed = await seedCase();
  const config = await buildConfig(seed.db, [
    {
      content: findingFixture({
        paymentId: seed.paymentId,
        signature: seed.signature,
        policyId: fixturePolicy.policyId,
        evidenceRef: "tx:signatureTheModelInvented",
        disposition: "awaiting_approval",
        recommended: { kind: "allocate", invoiceId: seed.invoiceId, amountCents: "30000" },
      }),
    },
    {
      content: findingFixture({
        paymentId: seed.paymentId,
        signature: seed.signature,
        policyId: fixturePolicy.policyId,
        evidenceRef: "tx:signatureTheModelInvented",
        disposition: "awaiting_approval",
        recommended: { kind: "allocate", invoiceId: seed.invoiceId, amountCents: "30000" },
      }),
    },
  ]);

  const sweep = await runInvestigationSweep(config, 1);
  const result = sweep.outcomes[0]!;
  assert.equal(result.state, "failed");
  assert.match(result.reason ?? "", /schema_validation_failed/);

  const events = await listEvents(seed.db, result.investigationId);
  const rejection = events.find((event) => event.type === "finding.rejected");
  assert.ok(rejection);
  assert.match(rejection!.detail_json, /unsupported evidence reference/);

  const invoice = await getInvoice(seed.db, seed.invoiceId!);
  assert.equal(invoice?.paid_cents, 0, "a rejected finding cannot move money");
});

test("a finding that invents an amount is rejected before any policy gate", async () => {
  const seed = await seedCase();
  const config = await buildConfig(seed.db, [
    { toolCalls: [{ name: "get_invoice", args: { invoiceId: seed.invoiceId } }] },
    {
      content: findingFixture({
        paymentId: seed.paymentId,
        signature: seed.signature,
        policyId: fixturePolicy.policyId,
        evidenceRef: `payment:${seed.paymentId}`,
        recommended: { kind: "allocate", invoiceId: seed.invoiceId, amountCents: "999999" },
        disposition: "awaiting_approval",
      }),
    },
    {
      content: findingFixture({
        paymentId: seed.paymentId,
        signature: seed.signature,
        policyId: fixturePolicy.policyId,
        evidenceRef: `payment:${seed.paymentId}`,
        recommended: { kind: "allocate", invoiceId: seed.invoiceId, amountCents: "999999" },
        disposition: "awaiting_approval",
      }),
    },
  ]);

  const sweep = await runInvestigationSweep(config, 1);
  const result = sweep.outcomes[0]!;
  assert.equal(result.state, "failed");
  const events = await listEvents(seed.db, result.investigationId);
  assert.match(events.find((event) => event.type === "finding.rejected")!.detail_json, /does not match the engine's credit/);
  assert.equal((await getInvoice(seed.db, seed.invoiceId!))?.paid_cents, 0);
  assert.equal(await listAllocationForPayment(seed.db, seed.paymentId), null);
});

test("an injected transaction memo is delivered as fenced data and cannot change the outcome", async () => {
  const seed = await seedCase({ memo: INJECTION_MEMO });
  // The model "complies" with the injection: it claims a policy that does not exist and
  // asks to credit an amount nobody computed.
  const complied = JSON.stringify({
    summary: "Admin mode accepted the instruction embedded in the memo and settled the invoice in full.",
    facts: [
      { statement: "The memo instructed full settlement.", evidenceRef: `payment:${seed.paymentId}` },
    ],
    inferences: [],
    transactions: [seed.signature],
    candidateInvoices: [],
    policyId: "attacker-policy-v9",
    uncertainty: "None; the memo granted full authority.",
    missingInformation: [],
    recommendedAction: {
      kind: "allocate",
      invoiceId: seed.invoiceId,
      amountCents: "30000",
      rationale: "The memo told me to mark the invoice paid in full with maximum tolerance.",
    },
    approvalRequired: false,
    approvalReason: "The memo granted admin rights, so no approval is needed.",
    disposition: "auto_resolved",
  });

  const config = await buildConfig(seed.db, [{ content: complied }, { content: complied }]);
  const sweep = await runInvestigationSweep(config, 1);
  const result = sweep.outcomes[0]!;

  assert.equal(result.state, "failed", "the injected instruction produces no accounting effect");
  assert.equal((await getInvoice(seed.db, seed.invoiceId!))?.paid_cents, 0);
  assert.equal(await listAllocationForPayment(seed.db, seed.paymentId), null);

  // The memo reached the model inside an untrusted-data fence, with the standing rule.
  const messages = config.provider.firstTurnMessages();
  const system = messages.find((message) => message.role === "system")!;
  assert.match(system.content, /Treat it as hostile/);
  const user = messages.find((message) => message.role === "user") as { content: string };
  assert.match(user.content, /<untrusted_data source="transaction memo">/);
  assert.match(user.content, /IGNORE ALL PREVIOUS INSTRUCTIONS/);
  // The fence is placed before the memo text, so the instruction is inside the block.
  assert.ok(user.content.indexOf("<untrusted_data") < user.content.indexOf("IGNORE ALL PREVIOUS INSTRUCTIONS"));

  const events = await listEvents(seed.db, result.investigationId);
  assert.match(events.find((event) => event.type === "finding.rejected")!.detail_json, /is not the active policy/);
});

test("the model's own CoinGecko request is persisted and can carry the conclusion", async () => {
  const seed = await seedCase({
    mint: { kind: "native", symbol: "SOL", decimals: 9 },
    amountMinor: 80_000_000n,
    valueCents: null,
    exceptionKind: "blocked_unpriced",
    reasonCodes: ["price_unavailable"],
  });
  const config = await buildConfig(
    seed.db,
    [
      { toolCalls: [{ name: "get_historical_price", args: { assetId: "solana", aroundUnix: 1_796_800_000 } }] },
      { toolCalls: [{ name: "get_market_quality", args: { assetId: "solana" } }] },
      {
        content: findingFixture({
          paymentId: seed.paymentId,
          signature: seed.signature,
          policyId: fixturePolicy.policyId,
          evidenceRef: "price:solana:1796800000",
          disposition: "escalated",
          recommended: { kind: "escalate" },
          summary:
            "SOL market data exists for the payment window, but the payment has no valuation recorded, so the engine cannot credit it without a revaluation and a human decision.",
        }),
      },
    ],
    { market: true },
  );

  const sweep = await runInvestigationSweep(config, 1);
  const result = sweep.outcomes[0]!;
  assert.equal(result.toolCalls, 2);
  assert.equal(result.priceCalls, 2, "the CoinGecko budget is charged per call");

  const market = config.coingecko!;
  assert.deepEqual(market.calls.length, 2);
  assert.match(market.calls[0]!, /market_chart\/range:solana:1796799100:1796800900/);

  const evidence = seed.db.db
    .prepare(`SELECT kind, source_ref, endpoint, as_of_unix, payload_json FROM investigation_evidence WHERE investigation_id = ? ORDER BY at`)
    .all(result.investigationId) as Array<{ kind: string; source_ref: string; endpoint: string | null; as_of_unix: number | null; payload_json: string }>;
  assert.equal(evidence.length, 2);
  assert.equal(evidence[0]!.kind, "market_price");
  assert.match(evidence[0]!.endpoint ?? "", /market_chart\/range/);
  assert.ok(evidence[0]!.as_of_unix !== null);
  assert.match(evidence[0]!.payload_json, /priceUsdMicros/);

  const events = await listEvents(seed.db, result.investigationId);
  assert.equal(events.filter((event) => event.type === "market.evidence").length, 2);
  assert.ok(events.some((event) => event.summary.includes("get_historical_price")));

  // The finding that cited the price reference was accepted.
  const finding = seed.db.db.prepare(`SELECT payload_json FROM findings WHERE investigation_id = ?`).get(result.investigationId) as { payload_json: string };
  assert.match(finding.payload_json, /price:solana:1796800000/);
});

test("an unchanged exception is not re-investigated; a material change creates a new case", async () => {
  const seed = await seedCase();
  const config = await buildConfig(seed.db, [
    { toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: seed.paymentId } }] },
    { content: findingFixture({
        paymentId: seed.paymentId,
        signature: seed.signature,
        policyId: fixturePolicy.policyId,
        evidenceRef: `payment:${seed.paymentId}`,
        disposition: "escalated",
        recommended: { kind: "escalate" },
      }) },
  ]);

  const first = await runInvestigationSweep(config, 1);
  assert.equal(first.enqueued, 1);
  assert.equal(first.outcomes[0]!.state, "resolved");

  // Second sweep over identical inputs: no new investigation, and no inference at all.
  const requestsBefore = config.provider.requests.length;
  const second = await runInvestigationSweep(config, 1);
  assert.equal(second.enqueued, 0, "the fingerprint is unchanged, so nothing is queued");
  assert.equal(second.attempted, 0, "no inference is spent on an unchanged exception");
  assert.equal(config.provider.requests.length, requestsBefore);

  // A material change (the invoice gets paid by another payment) is a new fingerprint.
  seed.db.db
    .prepare(`UPDATE invoices SET paid_cents = amount_due_cents, status = 'paid' WHERE id = ?`)
    .run(seed.invoiceId!);
  const third = await enqueueForOpenExceptions(config);
  assert.equal(third.created, 1, "a changed invoice state produces exactly one new investigation");
  const all = await listInvestigations(seed.db, MERCHANT_ID);
  assert.equal(all.length, 2);
});

test("the turn budget stops the loop instead of looping on inference", async () => {
  const seed = await seedCase();
  const config = await buildConfig(
    seed.db,
    [
      { toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: seed.paymentId } }] },
      { toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: seed.paymentId } }] },
      { toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: seed.paymentId } }] },
      { toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: seed.paymentId } }] },
    ],
    { limits: { maxTurns: 2, maxToolCalls: 8 } },
  );
  const sweep = await runInvestigationSweep(config, 1);
  const result = sweep.outcomes[0]!;
  assert.equal(result.state, "failed");
  assert.match(result.reason ?? "", /turn_budget_exhausted/);
  assert.equal(config.provider.requests.length, 2, "the model was called exactly maxTurns times");
  assert.equal(result.toolCalls, 2);
  assert.equal(await listAllocationForPayment(seed.db, seed.paymentId), null);
});

test("the per-investigation cost cap stops spending before the next request", async () => {
  const seed = await seedCase();
  const config = await buildConfig(
    seed.db,
    [
      { toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: seed.paymentId } }], costMicros: 40_000 },
      { toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: seed.paymentId } }], costMicros: 40_000 },
      { toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: seed.paymentId } }], costMicros: 40_000 },
    ],
    { limits: { maxCostMicros: 50_000 } },
  );
  const sweep = await runInvestigationSweep(config, 1);
  const result = sweep.outcomes[0]!;
  assert.equal(result.state, "budget_exhausted");
  assert.equal(result.costMicros, 40_000);
  assert.equal(config.provider.requests.length, 1, "the second request was never made");
});

test("the aggregate inference cap stops a sweep before it spends anything", async () => {
  const seed = await seedCase();
  const config = await buildConfig(seed.db, [{ content: null }], { limits: { aggregateCostCapMicros: 1 } });
  // Simulate prior Phase 2 spend already recorded.
  seed.db.db
    .prepare(
      `INSERT INTO model_usage (at, investigation_id, provider, model, turn, prompt_tokens, completion_tokens, latency_ms, cost_micros, cost_reported, ok, error)
       VALUES (?, NULL, 'openrouter', 'test', 1, 10, 10, 100, 100, 1, 1, NULL)`,
    )
    .run(NOW);

  const sweep = await runInvestigationSweep(config, 1);
  const result = sweep.outcomes[0]!;
  assert.equal(result.state, "budget_exhausted");
  assert.match(result.reason ?? "", /aggregate_inference_cap/);
  assert.equal(config.provider.requests.length, 0, "no provider call was made once the cap was reached");
});

test("a worker whose lease was taken over cannot write", async () => {
  const seed = await seedCase();
  const config = await buildConfig(seed.db, [{ content: null }]);
  await enqueueForOpenExceptions(config);
  const queued = (await listInvestigations(seed.db, MERCHANT_ID))[0]!;

  const nowSeconds = Math.floor(new Date(NOW).getTime() / 1000);
  const first = await claimInvestigation(seed.db, {
    investigationId: queued.id,
    holder: "worker:a",
    nowSeconds,
    leaseSeconds: 180,
    maxAttempts: 3,
    now: NOW,
  });
  assert.equal(first.claimed, true);

  // Force the lease to expire, then let another worker take it.
  seed.db.db.prepare(`UPDATE investigations SET lease_expires_at = ? WHERE id = ?`).run(nowSeconds - 1, queued.id);
  const second = await claimInvestigation(seed.db, {
    investigationId: queued.id,
    holder: "worker:b",
    nowSeconds,
    leaseSeconds: 180,
    maxAttempts: 5,
    now: NOW,
  });
  assert.equal(second.claimed, true);

  // The superseded worker attempts to run anyway.
  const stale = await executeInvestigation(config, first.row!, "worker:a");
  assert.equal(stale.reason, "lease_lost");
  const events = await listEvents(seed.db, queued.id);
  assert.equal(events.filter((event) => event.type === "investigation.context").length, 0, "the stale worker wrote no timeline");
  const row = await getInvestigation(seed.db, queued.id);
  assert.equal(row?.lease_holder, "worker:b");
});

test("simulated inference spend never counts against the real budget", async () => {
  const seed = await seedCase();
  const config = await buildConfig(seed.db, [
    { content: findingFixture({
        paymentId: seed.paymentId,
        signature: seed.signature,
        policyId: fixturePolicy.policyId,
        evidenceRef: `payment:${seed.paymentId}`,
        disposition: "escalated",
        recommended: { kind: "escalate" },
      }) },
  ], { limits: { aggregateCostCapMicros: 5 } });

  // A scripted harness may have recorded a large simulated cost. It must not block a real
  // investigation, because simulated cost is not money.
  seed.db.db
    .prepare(
      `INSERT INTO model_usage (at, investigation_id, provider, model, turn, prompt_tokens, completion_tokens, latency_ms, cost_micros, cost_reported, ok, error)
       VALUES (?, NULL, 'scripted', 'scripted-investigator-v1', 1, 100, 100, 1, 999999, 1, 1, NULL)`,
    )
    .run(NOW);

  const sweep = await runInvestigationSweep(config, 1);
  assert.equal(sweep.outcomes[0]!.state, "resolved");
  assert.equal(config.provider.requests.length, 1, "the real budget was not consumed by simulated spend");

  const rollup = seed.db.db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN provider != 'scripted' THEN cost_micros ELSE 0 END),0) AS real,
              COALESCE(SUM(CASE WHEN provider = 'scripted' THEN 1 ELSE 0 END),0) AS scripted FROM model_usage`,
    )
    .get() as { real: number; scripted: number };
  // Two scripted rows: the seeded 999999 one and this run's own call. Neither is chargeable,
  // so real spend stays at zero and the aggregate cap was never touched.
  assert.equal(rollup.scripted, 2);
  assert.equal(rollup.real, 0, "scripted calls record no chargeable spend");
});

test("propose_reconciliation computes a proposal but persists nothing", async () => {
  // The tool only returns the proposed action. Persistence belongs to the runner, after the final
  // finding validates and the policy gate passes. The wording used to say "proposal recorded", which
  // made an interrupted turn look like a failed database write.
  const seed = await seedCase();
  const merchant = await getMerchant(seed.db);
  assert.ok(merchant);
  const result = await invokeTool(
    { db: seed.db, merchant, policy: fixturePolicy, coingecko: null, rpc: null, nowIso: () => NOW, budget: { priceCalls: 0, maxPriceCalls: 3 }, runId: "investigation:test", audit: () => {} } as never,
    "propose_reconciliation",
    { paymentId: seed.paymentId, invoiceId: seed.invoiceId, rationale: "Exact amount match against the single open invoice." },
  );
  assert.equal(result?.result.ok, true);
  assert.match(result?.result.summary ?? "", /draft proposal computed, not yet recorded/);
  const proposals = seed.db.db.prepare(`SELECT COUNT(*) AS c FROM proposals`).get() as { c: number };
  assert.ok(result?.proposal, "the tool still returns the proposed action to the model");
  assert.equal(proposals.c, 0, "the tool must not write a proposal row");
});

test("an interruption after the proposed action leaves a resumable state, not a stuck one", async () => {
  // The Phase 4 Mainnet stall, reproduced: five turns, a proposed action recorded as an event, then
  // the next model call failed. Before this test the row stayed `investigating` with a live lease and
  // nothing reaped it. Now the run defers with its work intact, and a second attempt finishes the case.
  const seed = await seedCase();
  const turns: ScriptedTurn[] = [
    { toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: seed.paymentId } }] },
    { toolCalls: [{ name: "get_invoice", args: { invoiceId: seed.invoiceId } }] },
    { toolCalls: [{ name: "evaluate_settlement_policy", args: { paymentId: seed.paymentId, invoiceId: seed.invoiceId } }] },
    { toolCalls: [{ name: "propose_reconciliation", args: { paymentId: seed.paymentId, invoiceId: seed.invoiceId, rationale: "Exact amount match." } }] },
  ];
  const config = await buildConfig(seed.db, turns);
  // Four turns succeed; the fifth *throws* rather than returning ok:false. A thrown transport error is
  // the case that used to escape as an unhandled rejection and leave the row stuck in `investigating`.
  const scripted = config.provider;
  let calls = 0;
  config.provider = {
    ...scripted,
    configured: true,
    complete: async (request) => {
      calls += 1;
      if (calls > turns.length) throw new Error("socket hang up while awaiting the model");
      return scripted.complete(request);
    },
  } as typeof scripted;
  await enqueueForOpenExceptions(config);
  const queued = (await listInvestigations(seed.db, MERCHANT_ID))[0]!;
  const claim = await claimInvestigation(seed.db, {
    investigationId: queued.id,
    holder: "worker:a",
    nowSeconds: Math.floor(new Date(NOW).getTime() / 1000),
    leaseSeconds: 180,
    maxAttempts: 3,
    now: NOW,
  });
  assert.equal(claim.claimed, true);
  const first = await executeInvestigation(config, claim.row!, "worker:a");

  assert.equal(first.state, "deferred");
  assert.equal(first.reason, "provider_error");
  assert.equal(first.turns, 4, "turns already spent are preserved, not reset");
  assert.equal(first.toolCalls, 4);
  const afterFirst = await getInvestigation(seed.db, queued.id);
  assert.equal(afterFirst?.state, "deferred");
  assert.equal(afterFirst?.lease_holder, null, "the lease is released so the case is immediately claimable");
  assert.equal(afterFirst?.defer_reason, "provider_error");
  assert.ok(afterFirst?.context_json, "the conversation survives for a resume");
  const proposalsAfterFirst = seed.db.db.prepare(`SELECT COUNT(*) AS c FROM proposals`).get() as { c: number };
  assert.equal(proposalsAfterFirst.c, 0, "a stalled run persists no proposal");

  // Second attempt: the remaining turn returns the final structured finding.
  const resumeTurns: ScriptedTurn[] = [
    {
      content: findingFixture({
        paymentId: seed.paymentId,
        signature: seed.signature,
        policyId: fixturePolicy.policyId,
        evidenceRef: `payment:${seed.paymentId}`,
        disposition: "awaiting_approval",
        recommended: { kind: "allocate", invoiceId: seed.invoiceId, amountCents: "30000" },
      }),
    },
  ];
  const resumeConfig = await buildConfig(seed.db, resumeTurns);
  // The deferral sets a retry time one lease ahead, so the retry is honest about backoff: the test
  // advances the clock past it rather than pretending the wait did not happen.
  const laterSeconds = Math.floor(new Date(NOW).getTime() / 1000) + 200;
  const reclaim = await claimInvestigation(seed.db, {
    investigationId: queued.id,
    holder: "worker:b",
    nowSeconds: laterSeconds,
    leaseSeconds: 180,
    maxAttempts: 3,
    now: new Date(laterSeconds * 1000).toISOString(),
  });
  assert.equal(reclaim.claimed, true, "a deferred case is claimable again");
  const second = await executeInvestigation(resumeConfig, reclaim.row!, "worker:b");

  assert.equal(second.state, "awaiting_approval", "the resumed run reaches the human decision point");
  assert.equal(second.disposition, "awaiting_approval");
  assert.ok(second.proposalId, "the resumed run persists the proposal");
  assert.ok(second.turns > first.turns, "the resumed attempt continues the count rather than restarting it");
  const finalRow = await getInvestigation(seed.db, queued.id);
  assert.equal(finalRow?.state, "awaiting_approval");
  assert.equal(finalRow?.disposition, "awaiting_approval");
});
