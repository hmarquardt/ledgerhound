/**
 * Labelled harness for the human-approval path.
 *
 * WHY THIS EXISTS: the public demonstration must stay read-only, and an agent must never approve a
 * financial proposal on the owner's behalf. So the approval *mechanism* is exercised here instead:
 * a local, throwaway database, a scripted provider (recorded as `scripted`, never presented as
 * model output), and an operator named `operator:local-harness`. What it produces — the proposal,
 * the decision, the allocation, the journal entries, the invoice state and the conservation
 * arithmetic — is committed as evidence so the owner can see exactly what their own approval will
 * do, before they make it.
 *
 *   node tools/phase3/approval-harness.ts [--out evidence/phase3/approval-harness.json]
 */

import { writeFileSync } from "node:fs";
import { seedCase, MERCHANT_ID, NOW, policy } from "../../tests/helpers/investigation-fixture.ts";
import { ScriptedProvider } from "../../tests/helpers/scripted-provider.ts";
import { enqueueForOpenExceptions, executeInvestigation } from "../../src/agent/investigation/runner.ts";
import type { RunnerConfig } from "../../src/agent/investigation/runner.ts";
import { listInvestigations, claimInvestigation } from "../../src/db/investigations.ts";
import { decideProposal } from "../../src/agent/investigation/approval.ts";
import { conservation, getInvoice, getMerchant, listJournal } from "../../src/db/queries.ts";
import { DEFAULT_LIMITS } from "../../src/agent/investigation/types.ts";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

const OUT = arg("out", "evidence/phase3/approval-harness.json");
const OPERATOR = "operator:local-harness";

/** A defensible case: an unreferenced payment whose amount exactly matches one open invoice. */
const seed = await seedCase({
  signature: "sigHarnessApprovalExactMatch",
  amountMinor: 300_000_000n,
  valueCents: 30000n,
  invoiceNumber: "INV-HARNESS-0001",
  invoiceDueCents: 30000n,
});

const evidenceRef = `payment:${seed.paymentId}`;
const finding = JSON.stringify({
  summary:
    "A 300.00 payment arrived in an accepted token with no invoice reference. One open invoice is outstanding for exactly 300.00; the amounts match to the cent, but nothing on chain ties the payment to it.",
  facts: [
    { statement: "The transfer credited the merchant wallet with no Solana Pay reference attached.", evidenceRef },
    { statement: "One open invoice is outstanding for exactly 300.00.", evidenceRef },
  ],
  inferences: [],
  transactions: ["sigHarnessApprovalExactMatch"],
  candidateInvoices: [
    { invoiceId: seed.invoiceId, invoiceNumber: "INV-HARNESS-0001", outstandingCents: "30000", assessment: "exact match within tolerance" },
  ],
  policyId: policy.policyId,
  uncertainty: "The payer identity is not established, so the match rests on the exact amount and the absence of any competing invoice.",
  missingInformation: ["Payer confirmation of which invoice this settles"],
  recommendedAction: {
    kind: "allocate",
    invoiceId: seed.invoiceId,
    amountCents: "30000",
    rationale: "The amount matches the single open invoice exactly; allocating settles it and leaves no unexplained remainder.",
  },
  approvalRequired: true,
  approvalReason: "An unreferenced payment may only be allocated by a human under this policy.",
  disposition: "awaiting_approval",
});

const provider = new ScriptedProvider([
  { toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: seed.paymentId } }] },
  { toolCalls: [{ name: "get_invoice", args: { invoiceId: seed.invoiceId } }] },
  { toolCalls: [{ name: "evaluate_settlement_policy", args: { paymentId: seed.paymentId, invoiceId: seed.invoiceId } }] },
  { content: finding },
]);

const merchant = await getMerchant(seed.db);
if (!merchant) throw new Error("fixture merchant missing");

const config: RunnerConfig = {
  db: seed.db,
  merchant,
  policy,
  provider,
  coingecko: null,
  rpc: null,
  limits: DEFAULT_LIMITS,
  now: () => new Date(NOW),
};

await enqueueForOpenExceptions(config);
const queued = (await listInvestigations(seed.db, MERCHANT_ID))[0]!;
const nowSeconds = Math.floor(new Date(NOW).getTime() / 1000);
const claimed = await claimInvestigation(seed.db, {
  investigationId: queued.id,
  holder: "runner:harness",
  nowSeconds,
  leaseSeconds: 180,
  maxAttempts: 3,
  now: NOW,
});
if (!claimed.claimed || !claimed.row) throw new Error("the harness could not claim the investigation");
const outcome = await executeInvestigation(config, claimed.row, "runner:harness");

const proposalRow = seed.db.db
  .prepare(`SELECT id, state, kind, amount_cents, invoice_id, gate_json, rationale FROM proposals WHERE investigation_id = ?`)
  .get(queued.id) as { id: string; state: string; kind: string; amount_cents: number; invoice_id: string; gate_json: string; rationale: string } | undefined;
if (!proposalRow) throw new Error("the harness produced no proposal — the gate refused the recommendation");

const decision = await decideProposal({
  db: seed.db,
  merchantId: MERCHANT_ID,
  proposalId: proposalRow.id,
  decision: "approved",
  decidedBy: OPERATOR,
  note: "Harness approval: exact amount match against the single open invoice.",
  policy,
  now: new Date(new Date(NOW).getTime() + 60_000).toISOString(),
});

const invoiceId = seed.invoiceId ?? "";
const invoice = invoiceId ? await getInvoice(seed.db, invoiceId) : null;
const journal = await listJournal(seed.db, MERCHANT_ID, 200);
const totals = await conservation(seed.db, MERCHANT_ID);
const allocation = seed.db.db
  .prepare(`SELECT id, payment_id, invoice_id, amount_cents, reason, created_at FROM allocations WHERE payment_id = ?`)
  .get(seed.paymentId);
const decisions = seed.db.db
  .prepare(`SELECT decision, decided_by, note, at FROM proposal_decisions WHERE investigation_id = ? ORDER BY at`)
  .all(queued.id);
const events = seed.db.db
  .prepare(`SELECT seq, type, summary FROM investigation_events WHERE investigation_id = ? ORDER BY seq`)
  .all(queued.id);

const payload = {
  generatedAt: new Date().toISOString(),
  note: "Local harness on a throwaway database. The provider is scripted and labelled 'scripted'; the decision was made by operator:local-harness, not by the owner. This demonstrates the mechanism, not a real approval.",
  investigation: { id: queued.id, outcome: outcome.state, disposition: outcome.disposition, reason: outcome.reason },
  proposal: proposalRow,
  decision,
  decisions,
  allocation,
  invoice: invoice
    ? { number: invoice.invoice_number, status: invoice.status, due: invoice.amount_due_cents, paid: invoice.paid_cents, tolerance_applied: invoice.tolerance_applied_cents }
    : null,
  journal: journal.map((row) => ({ seq: row.seq, action: row.action, entity_id: row.entity_id, detail: row.detail_json, at: row.created_at })),
  conservation: totals,
  timeline: events,
};
writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`);

console.log(`investigation ${outcome.state}/${outcome.disposition} — proposal ${proposalRow.state} -> ${decision.state}`);
console.log(`allocation ${JSON.stringify(allocation)}`);
console.log(`invoice ${payload.invoice?.number}: due ${payload.invoice?.due} paid ${payload.invoice?.paid} status ${payload.invoice?.status}`);
console.log(`journal ${journal.length} entry(ies): ${journal.map((row) => row.action).join(", ")}`);
console.log(`conservation: allocated ${totals.allocatedCents} + unallocated ${totals.unallocatedCents} + overpayment ${totals.overpaymentCents} = valued ${totals.valuedCents} (ok: ${totals.conservationOk})`);
console.log(`written to ${OUT}`);
