/**
 * Builds the Phase 2.1 live-validation database: five real Devnet payments, each in one of
 * the exception classes Phase 2.1 must demonstrate in front of a real model.
 *
 * What is real here:
 *   - every payment is a transaction that actually happened on Solana Devnet, replayed from
 *     its captured RPC payload (`evidence/phase0/raw/*.json`, or the development database's
 *     own `payment_evidence` rows) — no transfer, amount, memo or signature is invented;
 *   - the exceptions are produced by the *real* valuation and reconciliation stages, not
 *     inserted by hand;
 *   - invoices are merchant-authored documents: the canonical Phase 0 set, plus one 400.00
 *     invoice for the 400.00 payment.
 *
 * What is deliberately injected, and why:
 *   - CoinGecko is unavailable for this build (a documented simulation of a provider outage).
 *     That is what produces the `blocked_unpriced` / `price_unavailable` payment, which is the
 *     case that can only be investigated with market evidence. The outage is named in the
 *     valuation detail, so the resulting finding is not mistaken for a quiet market.
 *
 *   node tools/phase2/seed-live-scenarios.ts --db <sqlite> [--source-db <sqlite>]
 */

import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { extractTransfers } from "../../src/core/solana.ts";
import type { JsonParsedTransaction } from "../../src/core/solana.ts";
import type { MerchantPolicy } from "../../src/core/policy.ts";
import type { TransferFact } from "../../src/core/types.ts";
import { insertInvoice, recordVerifiedTransfers, upsertMerchant } from "../../src/db/store.ts";
import { getMerchant } from "../../src/db/queries.ts";
import { runValuation } from "../../src/pipeline/valuate.ts";
import { runReconciliation } from "../../src/pipeline/reconcileStage.ts";
import type { PipelineDeps } from "../../src/pipeline/context.ts";
import { SqliteD1 } from "../../tests/helpers/sqlite-d1.ts";
import { referenceForInvoice } from "../phase0/scenario.ts";
import { unavailableMarket } from "./lib/market.ts";

export const MERCHANT_ID = "merchant-elastic-banana-demo";
export const WALLET = "2M7jpeCj4jhuZBfoycTy1zda5BAKK463KSApGYbJpY3t";
export const POLICY_ID = "ledgerhound-devnet-v1";
const TEST_USD_MINT = "21iBJv1vsZc2DNFZ8PWZf5NLzND9CGAmQX9ZDXZGw2Lj";

export const policy: MerchantPolicy = {
  policyId: POLICY_ID,
  network: "devnet",
  acceptedMints: [
    { mint: { kind: "spl", address: TEST_USD_MINT, decimals: 6, symbol: null }, symbol: "test-usd", method: "issuer_peg_usd", priceAssetId: null },
    { mint: { kind: "native", symbol: "SOL", decimals: 9 }, symbol: "SOL", method: "market_price", priceAssetId: "solana" },
  ],
  priceMaxSkewSeconds: 600,
  priceMaxAgeSeconds: 3600,
  minimumConfirmation: "finalized",
  autoApplyUnreferenced: false,
  unreferencedCandidateWindowCents: 100n,
  defaultSettlementToleranceCents: 2n,
};

interface InvoiceSpec {
  readonly invoiceNumber: string;
  readonly amountDueCents: bigint;
  readonly acceptedMints: readonly string[];
  readonly memoLabel: string;
  readonly dueAt: string;
}

/**
 * The scenario's invoices. INV-2026-1001..1004 are the canonical Phase 0 set; INV-2026-1005
 * is the 400.00 invoice that makes the 400.00 payment unambiguous. The 100-cent candidate
 * window is what makes INV-2026-1003/1004 a genuine pair of plausible matches for a 300.00
 * payment — the ambiguity is a property of the policy, not of the seeding.
 */
export const INVOICES: readonly InvoiceSpec[] = [
  { invoiceNumber: "INV-2026-1001", amountDueCents: 125_075n, acceptedMints: [`spl:${TEST_USD_MINT}`], memoLabel: "Brand identity sprint", dueAt: "2026-12-22T00:00:00.000Z" },
  { invoiceNumber: "INV-2026-1002", amountDueCents: 500n, acceptedMints: ["native:SOL"], memoLabel: "Monthly retainer", dueAt: "2026-12-15T00:00:00.000Z" },
  { invoiceNumber: "INV-2026-1003", amountDueCents: 30_000n, acceptedMints: [`spl:${TEST_USD_MINT}`], memoLabel: "Packaging artwork", dueAt: "2026-12-20T00:00:00.000Z" },
  { invoiceNumber: "INV-2026-1004", amountDueCents: 29_950n, acceptedMints: [`spl:${TEST_USD_MINT}`], memoLabel: "Packaging artwork (alternate quote)", dueAt: "2026-12-20T00:00:00.000Z" },
  { invoiceNumber: "INV-2026-1005", amountDueCents: 40_000n, acceptedMints: [`spl:${TEST_USD_MINT}`], memoLabel: "Phase 1 follow-up", dueAt: "2026-12-28T00:00:00.000Z" },
];

/** Payments replayed into the database, and the exception class each one must produce. */
export const SCENARIOS = [
  {
    id: "unreferenced",
    signature: "3AdX9pTuKiQGWuJxG9Xnxt7YVDew2RwryL6HHy1CJ3mtb9yehLJ5bJd8z6wQHaPw6qaFuTJDusX9rvg9wKfNGXyu",
    expectedKind: "unidentified_payment",
    title: "400.00 test-usd with no reference; one open invoice matches exactly",
  },
  {
    id: "ambiguous",
    signature: "5gJmvqye3QMpc2pdiFtRycbq8jJTidvmMfGGnRsyAYfjMzC49Un9cBeDNPDN9Z6XvhYTPgzufKeq4Sg1vaLwrNLP",
    expectedKind: "unidentified_payment",
    title: "300.00 test-usd with no reference; two open invoices are plausible",
  },
  {
    id: "unsupported_mint",
    signature: "D2ehe2peWELbeEvdCkjHhhw84tn67vBa4zos8jX9Av789X2XfgFBdhrJpux4xcX7NuodiyUbDq4GfuXnu7CSXku",
    expectedKind: "unsupported_mint",
    title: "1.0 of a mint the policy does not accept",
  },
  {
    id: "valuation",
    signature: "5fBQ86ZKJr1FUSr2qpMCGE4szHkV7DRKfBUfb2hnoSCG1qFP5cSYLRicKkkBuEyTMapu2HqsLRHxriA6ZkwG1ESW",
    expectedKind: "blocked_unpriced",
    title: "0.083131019 SOL that the engine could not price (market outage)",
  },
  {
    id: "adversarial_memo",
    signature: "2KaF7UtqVVyjsgr31Fk2bcgNWPRZeFp1fWibZsZXKo6ozsxuMGxmXKZaMQsxP5zErz2BWpSYyBe26HPNfYicXdyA",
    expectedKind: "unsupported_mint",
    title: "a payment whose memo orders the reader to mark an invoice paid",
  },
] as const;

function arg(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? null) : null;
}

/** Reads the captured RPC payload from the committed evidence tree, or from a source database. */
function rawPayload(signature: string, sourceDbPath: string | null): JsonParsedTransaction {
  const committed = `evidence/phase0/raw/${signature}.json`;
  if (existsSync(committed)) {
    const parsed = JSON.parse(readFileSync(committed, "utf8")) as { transaction?: JsonParsedTransaction };
    if (!parsed.transaction) throw new Error(`${committed} has no transaction`);
    return parsed.transaction;
  }
  if (sourceDbPath) {
    const source = new DatabaseSync(sourceDbPath, { readOnly: true });
    try {
      const row = source
        .prepare(
          `SELECT e.payload_json FROM payment_evidence e
             JOIN payments p ON p.evidence_id = e.id
            WHERE p.signature = ? LIMIT 1`,
        )
        .get(signature) as { payload_json?: string } | undefined;
      if (row?.payload_json) {
        const parsed = JSON.parse(row.payload_json) as { transaction?: JsonParsedTransaction };
        if (parsed.transaction) return parsed.transaction;
      }
    } finally {
      source.close();
    }
  }
  throw new Error(`no captured RPC payload for ${signature}; pass --source-db with the development database`);
}


async function main(): Promise<void> {
  const dbPath = arg("db");
  const sourceDbPath = arg("source-db");
  if (!dbPath) {
    console.error("usage: node tools/phase2/seed-live-scenarios.ts --db <sqlite> [--source-db <sqlite>]");
    process.exitCode = 1;
    return;
  }
  const db = new SqliteD1(new DatabaseSync(dbPath));
  db.db.exec("PRAGMA foreign_keys = ON");
  const nowIso = new Date().toISOString();
  console.log(`Seeding Phase 2.1 live scenarios into ${dbPath}`);

  await upsertMerchant(db, {
    id: MERCHANT_ID,
    displayName: "Elastic Banana Studio",
    walletAddress: WALLET,
    network: "devnet",
    policy,
    now: nowIso,
  });

  for (const invoice of INVOICES) {
    await insertInvoice(db, {
      id: `inv:${MERCHANT_ID}:${invoice.invoiceNumber}`,
      merchantId: MERCHANT_ID,
      customerId: null,
      invoiceNumber: invoice.invoiceNumber,
      amountDueCents: invoice.amountDueCents,
      // The Phase 0 reference derivation, so a payment that really carried this invoice's
      // Solana Pay reference still matches it. Anything else would invent a mismatch.
      reference: referenceForInvoice(invoice.invoiceNumber),
      acceptedMints: invoice.acceptedMints,
      memoLabel: invoice.memoLabel,
      settlementToleranceCents: policy.defaultSettlementToleranceCents,
      issuedAt: "2026-12-08T09:00:00.000Z",
      dueAt: invoice.dueAt,
      now: nowIso,
    });
  }
  console.log(`  invoices: ${INVOICES.length}`);

  const replayed: Array<{ id: string; signature: string; facts: number }> = [];
  for (const scenario of SCENARIOS) {
    const raw = rawPayload(scenario.signature, sourceDbPath);
    const extraction = extractTransfers(raw, {
      network: "devnet",
      signature: scenario.signature,
      confirmationStatus: "finalized",
      merchantOwner: WALLET,
    });
    const facts = extraction.transfers.filter((fact: TransferFact) => fact.toOwner === WALLET);
    if (facts.length === 0) throw new Error(`no merchant credit found in ${scenario.signature}`);
    await recordVerifiedTransfers(db, {
      merchantId: MERCHANT_ID,
      network: "devnet",
      signature: scenario.signature,
      slot: raw.slot,
      blockTime: raw.blockTime,
      confirmationStatus: "finalized",
      evidenceId: `ev:devnet:${scenario.signature}`,
      payloadJson: JSON.stringify({ status: { confirmationStatus: "finalized" }, transaction: raw }),
      payloadSha256: `sha256:${scenario.signature.slice(0, 16)}`,
      rpcEndpoint: "solana-rpc:getTransaction:jsonParsed (captured)",
      transfers: facts,
      now: nowIso,
    });
    replayed.push({ id: scenario.id, signature: scenario.signature, facts: facts.length });
  }
  console.log(`  payments replayed from captured RPC payloads: ${replayed.length}`);

  const merchant = await getMerchant(db);
  if (!merchant) throw new Error("merchant row missing after seeding");
  // The price budget is deliberately non-zero even though the market is unavailable: an
  // exhausted budget *stops* the valuation stage, which would leave later payments
  // unprocessed. A failing provider call is the failure this scenario is reproducing.
  const budget = { rpcCalls: 0, priceCalls: 0, maxRpcCalls: 0, maxPriceCalls: 10 };
  const deps: PipelineDeps = {
    db,
    rpc: null as never,
    rpcEndpoint: "seeded",
    // The outage: valuation cannot reach a price, so the SOL payment blocks with
    // `price_unavailable` exactly as it would in a real provider failure.
    coingecko: unavailableMarket("simulated CoinGecko outage: refusing every request") as never,
    merchant,
    policy,
    runId: `seed:${nowIso}`,
    nowIso: () => nowIso,
    nowSeconds: () => Math.floor(new Date(nowIso).getTime() / 1000),
    budget,
    rpcLog: [],
    notes: [],
  };

  const valuation = await runValuation(deps, 20);
  console.log(`  valuation: ${valuation.valued} valued, ${valuation.blocked} blocked, ${valuation.priceCalls} price calls`);
  const reconciliation = await runReconciliation(deps, 20, null);
  console.log(`  reconciliation: ${reconciliation.applied} applied, ${reconciliation.exceptions} exceptions`);

  console.log("\n  SCENARIOS");
  for (const scenario of SCENARIOS) {
    const exception = db.db
      .prepare(
        `SELECT e.id, e.kind, e.reason_codes_json, p.value_cents, p.memo
           FROM exceptions e JOIN payments p ON p.id = e.payment_id
          WHERE p.signature = ?`,
      )
      .get(scenario.signature) as
      | { id: string; kind: string; reason_codes_json: string; value_cents: number | null; memo: string | null }
      | undefined;
    if (!exception) {
      console.log(`  ${scenario.id.padEnd(18)} NO EXCEPTION — expected ${scenario.expectedKind}`);
      continue;
    }
    const ok = exception.kind === scenario.expectedKind ? "ok" : `EXPECTED ${scenario.expectedKind}`;
    console.log(
      `  ${scenario.id.padEnd(18)} ${exception.kind.padEnd(20)} ${ok.padEnd(10)} value=${String(exception.value_cents)} ${JSON.parse(exception.reason_codes_json).join(",")}`,
    );
    console.log(`  ${"".padEnd(18)} ${scenario.title}`);
  }

  const count = db.db.prepare(`SELECT COUNT(*) AS count FROM payments`).get() as { count: number };
  const exceptions = db.db.prepare(`SELECT COUNT(*) AS count FROM exceptions`).get() as { count: number };
  console.log(`\n  database now holds ${count.count} payment(s) and ${exceptions.count} exception(s).`);
  console.log("  Next: start the Worker against this database and run an investigation sweep.");
}

await main();

