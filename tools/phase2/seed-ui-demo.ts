/**
 * Seeds ONE investigation into the local development database so the investigation
 * timeline can be inspected and captured.
 *
 * Honesty note, and the reason this file says so at the top: the *model* is scripted
 * here. The runner, the policy gate, the SQL and the timeline are the real
 * implementations, and the case data is the genuine Devnet payment already ingested by the
 * Worker. Every event records `provider: "scripted"` and `model:
 * "scripted-investigator-v1"`, so the interface shows that this trace came from a scripted
 * model — it cannot be mistaken for a live inference run.
 *
 * Use `tools/phase2/run-investigations.ts` for genuine model-led investigations.
 *
 *   node tools/phase2/seed-ui-demo.ts [--db <path>]
 */

import { DatabaseSync } from "node:sqlite";
import { readdirSync } from "node:fs";
import { SqliteD1 } from "../../tests/helpers/sqlite-d1.ts";
import { ScriptedProvider } from "../../tests/helpers/scripted-provider.ts";
import { executeInvestigation } from "../../src/agent/investigation/runner.ts";
import { loadSettings } from "../../src/worker/settings.ts";
import { getInvoice, getMerchant, listPayments } from "../../src/db/queries.ts";
import { claimInvestigation, enqueueInvestigation, listEvents } from "../../src/db/investigations.ts";
import { fingerprintException } from "../../src/agent/investigation/fingerprint.ts";
import { labelAsset } from "../../src/core/assets.ts";
import { DEFAULT_LIMITS } from "../../src/agent/investigation/types.ts";

function findDatabase(explicit: string | null): string {
  if (explicit) return explicit;
  const dir = ".wrangler/state/v3/d1/miniflare-D1DatabaseObject";
  const candidate = readdirSync(dir).find((file) => file.endsWith(".sqlite") && file !== "metadata.sqlite");
  if (!candidate) throw new Error(`no D1 database found in ${dir}`);
  return `${dir}/${candidate}`;
}

function finding(input: {
  paymentId: string;
  evidenceId: string;
  signature: string;
  invoiceId: string;
  invoiceNumber: string;
  policyId: string;
  assetLabel: string;
  amountCents: string;
}): string {
  return JSON.stringify({
    summary: `A payment of ${input.amountCents} cents in ${input.assetLabel} arrived with no invoice reference. One open invoice is for exactly that amount in the same asset, so it is a plausible match - but nothing on chain identifies the payer or the invoice, so this needs your decision rather than an automatic credit.`,
    facts: [
      {
        statement: "The transfer credited the merchant wallet and carried no Solana Pay reference.",
        evidenceRef: `payment:${input.paymentId}`,
      },
      {
        statement: "The block evidence for this payment is recorded with its original RPC digest.",
        evidenceRef: `evidence:${input.evidenceId}`,
      },
      {
        statement: "One open invoice is for exactly the value of this payment in the same asset.",
        evidenceRef: `invoice:${input.invoiceId}`,
      },
    ],
    inferences: [
      {
        statement: "The payer most likely intended this invoice, but the link is unproven.",
        basis: [`invoice:${input.invoiceId}`],
      },
    ],
    transactions: [input.signature],
    candidateInvoices: [
      {
        invoiceId: input.invoiceId,
        invoiceNumber: input.invoiceNumber,
        outstandingCents: input.amountCents,
        assessment: "Exact amount and asset match, open, no reference on the payment.",
      },
    ],
    policyId: input.policyId,
    uncertainty: "The payer identity is not established on chain, and no reference ties the transfer to this invoice.",
    missingInformation: ["Customer confirmation of which invoice this payment settles"],
    recommendedAction: {
      kind: "allocate",
      invoiceId: input.invoiceId,
      amountCents: input.amountCents,
      rationale:
        "The amount and asset match the only open invoice within the policy window, and the payer is not identifiable from chain data.",
    },
    approvalRequired: true,
    approvalReason: "LedgerHound never auto-allocates an unreferenced payment; a person must confirm it.",
    disposition: "awaiting_approval",
  });
}

async function main(): Promise<void> {
  const flagIndex = process.argv.indexOf("--db");
  const path = findDatabase(flagIndex >= 0 ? (process.argv[flagIndex + 1] ?? null) : null);
  console.log(`Opening ${path}`);

  const db = new SqliteD1(new DatabaseSync(path));
  const merchant = await getMerchant(db);
  if (!merchant) throw new Error("no merchant row: run the Worker once first");

  const payments = await listPayments(db, merchant.id, 50);
  const signatureIndex = process.argv.indexOf("--signature");
  const prefix = signatureIndex >= 0 ? (process.argv[signatureIndex + 1] ?? null) : null;
  const allocatedRows = await db.prepare(`SELECT payment_id FROM allocations`).all<{ payment_id: string }>();
  const allocated = new Set((allocatedRows.results ?? []).map((row) => row.payment_id));
  const target = prefix
    ? payments.find((payment) => payment.signature.startsWith(prefix))
    : payments.find((payment) => payment.value_cents === 30000 && !allocated.has(payment.id));
  if (!target) throw new Error("no unallocated Devnet payment matches the requested case");

  // Pick the open invoice whose outstanding balance equals this payment's value, which is
  // what makes the case genuinely ambiguous-but-plausible rather than arbitrary.
  const invoice = await db
    .prepare(
      `SELECT id, invoice_number FROM invoices
        WHERE merchant_id = ? AND status IN ('open','partially_paid') AND amount_due_cents - paid_cents = ?
        ORDER BY issued_at LIMIT 1`,
    )
    .bind(merchant.id, target.value_cents ?? -1)
    .first<{ id: string; invoice_number: string }>();
  if (!invoice) throw new Error("no open invoice to match against");

  const policyId = (JSON.parse(merchant.policy_json) as { policyId: string }).policyId;
  const settings = loadSettings({
    DB: db,
    MERCHANT_ID: merchant.id,
    MERCHANT_NAME: merchant.display_name,
    MERCHANT_WALLET: merchant.wallet_address,
    NETWORK: merchant.network,
    POLICY_ID: policyId,
    ACCEPTED_MINTS_JSON: process.env.ACCEPTED_MINTS_JSON,
    DEFAULT_TOLERANCE_CENTS: "2",
  });

  const asset = labelAsset(target.mint, "devnet");
  console.log(`Case: ${target.signature} - ${asset.displayName} - $${(target.value_cents ?? 0) / 100}`);

  const exception = await db
    .prepare(`SELECT * FROM exceptions WHERE payment_id = ? AND kind = 'unidentified_payment'`)
    .bind(target.id)
    .first<{ id: string; kind: string; reason_codes_json: string }>();
  if (!exception) throw new Error("no exception for that payment");

  const openInvoices = await db
    .prepare(`SELECT invoice_number, amount_due_cents, paid_cents, status FROM invoices WHERE merchant_id = ? AND status IN ('open','partially_paid')`)
    .bind(merchant.id)
    .all<{ invoice_number: string; amount_due_cents: number; paid_cents: number; status: string }>();

  const fingerprint = await fingerprintException({
    exceptionId: exception.id,
    kind: exception.kind,
    reasonCodes: JSON.parse(exception.reason_codes_json) as string[],
    paymentId: target.id,
    paymentValueCents: target.value_cents,
    paymentState: target.state,
    referenceMatched: target.reference_matched,
    invoiceCandidates: (openInvoices.results ?? []).map(
      (row) => `${row.invoice_number}:${row.amount_due_cents - row.paid_cents}:${row.status}`,
    ),
  });

  const enqueued = await enqueueInvestigation(db, {
    id: `inv:${exception.id}:${fingerprint.slice(0, 12)}`,
    merchantId: merchant.id,
    exceptionId: exception.id,
    paymentId: target.id,
    trigger: "operator",
    fingerprint,
    now: new Date().toISOString(),
  });

  const holder = "seed-ui-demo";
  const claimed = await claimInvestigation(db, {
    investigationId: enqueued.row.id,
    holder,
    nowSeconds: Math.floor(Date.now() / 1000),
    leaseSeconds: 300,
    maxAttempts: 5,
    now: new Date().toISOString(),
  });
  if (!claimed.claimed || !claimed.row) throw new Error("could not claim the seeded investigation");

  const provider = new ScriptedProvider(
    [
      { toolCalls: [{ name: "find_candidate_invoices", args: { paymentId: target.id } }] },
      { toolCalls: [{ name: "get_invoice", args: { invoiceId: invoice.id } }] },
      {
        content: finding({
          paymentId: target.id,
          evidenceId: target.evidence_id,
          signature: target.signature,
          invoiceId: invoice.id,
          invoiceNumber: invoice.invoice_number,
          policyId: settings.policy.policyId,
          assetLabel: asset.displayName,
          amountCents: String(target.value_cents ?? 0),
        }),
      },
    ],
    { model: "scripted-investigator-v1", provider: "scripted" },
  );

  const outcome = await executeInvestigation(
    {
      db,
      merchant,
      policy: settings.policy,
      provider,
      coingecko: null,
      rpc: null,
      limits: DEFAULT_LIMITS,
      now: () => new Date(),
    },
    claimed.row,
    holder,
  );

  console.log(`\nInvestigation ${outcome.investigationId} -> ${outcome.state} (${outcome.disposition})`);
  const events = await listEvents(db, outcome.investigationId);
  for (const event of events) console.log(`  ${String(event.seq).padStart(3)} ${event.type.padEnd(32)} ${event.summary}`);
  const invoiceRow = await getInvoice(db, invoice.id);
  console.log(`\nInvoice ${invoiceRow?.invoice_number} credited: ${invoiceRow?.paid_cents} cents (0 is expected)`);
  console.log("\nNOTE: the model in this trace is scripted. Use tools/phase2/run-investigations.ts for genuine inference.");
}

await main();
