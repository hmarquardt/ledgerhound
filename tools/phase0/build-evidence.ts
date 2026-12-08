/**
 * Phase 0 deterministic reconciliation proof.
 *
 * Inputs are the raw `getTransaction` payloads captured by the verifier, not the
 * verifier's summary. Facts are re-extracted from chain data, valued, and fed to
 * the reconciliation engine. Five runs are produced:
 *
 *   run1  first ingestion                        -> the real outcomes
 *   run2  identical re-ingestion                 -> every transfer is a duplicate
 *   run3  duplicate transfer inside one batch     -> duplicate-payment protection
 *   run4  price evidence 2h away from the payment -> price_stale, accounting blocked
 *   run5  no price evidence at all                -> price_unavailable, blocked
 *
 * Every run is written to evidence/phase0/ so the result can be reproduced from
 * committed artefacts.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { extractTransfers } from "../../src/core/solana.ts";
import type { JsonParsedTransaction } from "../../src/core/solana.ts";
import { valueTransfer } from "../../src/core/pricing.ts";
import type { PriceSeries } from "../../src/core/pricing.ts";
import { reconcile } from "../../src/core/reconcile.ts";
import { formatUsdCents } from "../../src/core/money.ts";
import type { TransferFact, Valuation } from "../../src/core/types.ts";
import { buildInvoices, buildPolicy } from "../phase0/scenario.ts";
import { canonicalScenario } from "./scenario-labels.ts";
import { loadRegistry } from "../devnet-sim/assets.ts";
import { EVIDENCE_DIR, readJson, writeJson } from "../devnet-sim/lib.ts";

interface VerifiedLedger {
  readonly verifiedAt: string;
  readonly transactions: readonly {
    readonly scenario: string;
    readonly signature: string;
    readonly blockTime: number | null;
    readonly rawEvidencePath: string;
    readonly toOwner: string;
  }[];
}

interface PricingEvidence {
  readonly retrievedAtUnix?: number;
  readonly observed: {
    readonly granularitySeconds: number;
    readonly samples: readonly { readonly asOfUnix: number; readonly priceUsdMicros: string }[];
  };
}

export interface LoadedFacts {
  readonly facts: readonly TransferFact[];
  readonly scenarioBySignature: ReadonlyMap<string, string>;
}

/** Re-derive transfer facts from the committed raw RPC payloads. */
export function factsFromRawEvidence(ledger: VerifiedLedger): LoadedFacts {
  const facts: TransferFact[] = [];
  const scenarioBySignature = new Map<string, string>();
  for (const entry of ledger.transactions) {
    const raw = readJson<{
      status: { confirmationStatus?: string } | null;
      transaction: JsonParsedTransaction;
    }>(join(process.cwd(), entry.rawEvidencePath));
    const confirmationStatus = raw.status?.confirmationStatus ?? "confirmed";
    const extraction = extractTransfers(raw.transaction, {
      network: "devnet",
      signature: entry.signature,
      confirmationStatus: confirmationStatus as TransferFact["confirmationStatus"],
      merchantOwner: entry.toOwner || undefined,
    });
    scenarioBySignature.set(entry.signature, entry.scenario);
    facts.push(...extraction.transfers);
  }
  return { facts, scenarioBySignature };
}

function priceSeriesFrom(pricing: PricingEvidence, retrievedAtUnix: number): PriceSeries {
  return {
    source: "coingecko",
    sourceRef: "coingecko:pro-api.coingecko.com:/coins/solana/market_chart/range",
    assetId: "solana",
    samples: pricing.observed.samples.map((sample) => ({
      asOfUnix: sample.asOfUnix,
      priceUsdMicros: BigInt(sample.priceUsdMicros),
    })),
    retrievedAtUnix,
    granularitySeconds: pricing.observed.granularitySeconds,
  };
}

function shifted(series: PriceSeries, deltaSeconds: number): PriceSeries {
  return {
    ...series,
    samples: series.samples.map((sample) => ({
      asOfUnix: sample.asOfUnix + deltaSeconds,
      priceUsdMicros: sample.priceUsdMicros,
    })),
  };
}

function conservation(
  run: ReturnType<typeof reconcile>,
  valuations: ReadonlyMap<string, Valuation>,
) {
  let valuedCents = 0n;
  let allocatedCents = 0n;
  let excessCents = 0n;
  const firstSeen = new Set<string>();
  for (const decision of run.decisions) {
    if (firstSeen.has(decision.ingestKey)) continue;
    firstSeen.add(decision.ingestKey);
    const valuation = valuations.get(decision.ingestKey);
    if (valuation?.valueCents != null) valuedCents += valuation.valueCents;
    if (decision.allocation) allocatedCents += decision.allocation.amountCents;
    excessCents += decision.excessCents;
  }
  return {
    valuedCents: valuedCents.toString(),
    allocatedCents: allocatedCents.toString(),
    excessCents: excessCents.toString(),
    conserved: allocatedCents + excessCents === valuedCents,
  };
}

async function main(): Promise<void> {
  const ledgerPath = join(EVIDENCE_DIR, "transactions.json");
  const pricingPath = join(EVIDENCE_DIR, "pricing.json");
  if (!existsSync(ledgerPath)) throw new Error("run `npm run devnet:verify` first");
  if (!existsSync(pricingPath)) throw new Error("run `npm run phase0:pricing` first");

  const registry = loadRegistry();
  if (!registry) throw new Error("run `npm run devnet:assets` first");
  const pick = (key: "test-usdc" | "unsupported") => {
    const mint = registry.mints.find((entry) => entry.assetKey === key);
    if (!mint) throw new Error(`asset registry has no ${key}`);
    return mint;
  };

  const assets = {
    testUsdcMint: pick("test-usdc").address,
    testUsdcDecimals: pick("test-usdc").decimals,
    unsupportedMint: pick("unsupported").address,
    unsupportedDecimals: pick("unsupported").decimals,
  };
  const invoices = buildInvoices(assets);
  const policy = buildPolicy(assets);

  const ledger = readJson<VerifiedLedger>(ledgerPath);
  const pricing = readJson<PricingEvidence>(pricingPath);
  const { facts, scenarioBySignature } = factsFromRawEvidence(ledger);
  // The run clock is the evidence capture instant, not wall-clock now. Without
  // this the proof would embed a different timestamp on every rebuild.
  const nowUnix = pricing.retrievedAtUnix ?? Math.floor(Date.now() / 1000);
  const series = priceSeriesFrom(pricing, nowUnix);
  const createdAt = new Date().toISOString();

  const valuations = new Map<string, Valuation>();
  for (const fact of facts) {
    valuations.set(fact.ingestKey, valueTransfer(fact, policy, series, nowUnix));
  }

  const run1 = reconcile({
    runId: "phase0-run1-first-ingestion",
    createdAt,
    policy,
    invoices,
    transfers: facts,
    valuations,
    alreadyIngested: [],
  });

  const run2 = reconcile({
    runId: "phase0-run2-idempotent-reingest",
    createdAt,
    policy,
    invoices,
    transfers: facts,
    valuations,
    alreadyIngested: facts.map((fact) => fact.ingestKey),
  });

  const run3 = reconcile({
    runId: "phase0-run3-duplicate-payment",
    createdAt,
    policy,
    invoices,
    transfers: [...facts, ...facts.filter((fact) => fact.mint.kind === "native")],
    valuations,
    alreadyIngested: [],
  });

  const run4 = reconcile({
    runId: "phase0-run4-stale-price",
    createdAt,
    policy,
    invoices,
    transfers: facts,
    valuations: new Map(
      facts.map((fact) => [
        fact.ingestKey,
        valueTransfer(fact, policy, shifted(series, 7_200), nowUnix),
      ]),
    ),
    alreadyIngested: [],
  });

  const run5 = reconcile({
    runId: "phase0-run5-price-unavailable",
    createdAt,
    policy,
    invoices,
    transfers: facts,
    valuations: new Map(
      facts.map((fact) => [fact.ingestKey, valueTransfer(fact, policy, null, nowUnix)]),
    ),
    alreadyIngested: [],
  });

  const summary = (run: ReturnType<typeof reconcile>) =>
    run.decisions.map((decision) => ({
      scenario: canonicalScenario(scenarioBySignature.get(decision.signature) ?? "unknown"),
      signature: decision.signature,
      outcome: decision.outcome,
      reasonCodes: decision.reasonCodes,
      valueCents: decision.valuation.valueCents?.toString() ?? null,
      allocatedCents: decision.allocation?.amountCents.toString() ?? null,
      invoiceNumber: decision.allocation?.invoiceNumber ?? null,
      excessCents: decision.excessCents.toString(),
      remainingCents: decision.remainingCents?.toString() ?? null,
      candidateInvoices: decision.candidateInvoices.map((candidate) => candidate.invoiceNumber),
      humanApprovalRequired: decision.humanApprovalRequired,
      priceSource: decision.valuation.price?.source ?? null,
      priceAsOfIso:
        decision.valuation.price === null
          ? null
          : new Date(decision.valuation.price.asOfUnix * 1000).toISOString(),
    }));

  writeJson(join(EVIDENCE_DIR, "reconciliation.json"), {
    meta: {
      engine: "ledgerhound/src/core/reconcile.ts",
      policyId: policy.policyId,
      network: "devnet",
      generatedAt: createdAt,
      disclaimer:
        "Devnet only. Values are simulated reference valuations of valueless Devnet assets, produced with integer arithmetic.",
      inputs: {
        transactions: "evidence/phase0/transactions.json",
        rawPayloads: "evidence/phase0/raw/*.json",
        pricing: "evidence/phase0/pricing.json",
        assets: "evidence/phase0/assets.json",
      },
    },
    policy,
    invoices: invoices.map((invoice) => ({
      ...invoice,
      amountDueCents: invoice.amountDueCents.toString(),
    })),
    valuations: [...valuations.values()].map((valuation) => ({
      status: valuation.status,
      reasonCode: valuation.reasonCode,
      valueCents: valuation.valueCents?.toString() ?? null,
      valueUsdMicros: valuation.valueUsdMicros?.toString() ?? null,
      price:
        valuation.price === null
          ? null
          : { ...valuation.price, priceUsdMicros: valuation.price.priceUsdMicros.toString() },
      detail: valuation.detail,
    })),
    run1_first_ingestion: { decisions: summary(run1), invoiceStates: run1.invoiceStates },
    run2_idempotent_reingest: { decisions: summary(run2), invoiceStates: run2.invoiceStates },
    run3_duplicate_payment: { decisions: summary(run3), invoiceStates: run3.invoiceStates },
    run4_stale_price: { decisions: summary(run4), invoiceStates: run4.invoiceStates },
    run5_price_unavailable: { decisions: summary(run5), invoiceStates: run5.invoiceStates },
    conservation: conservation(run1, valuations),
  });

  for (const decision of run1.decisions) {
    const scenario = canonicalScenario(scenarioBySignature.get(decision.signature) ?? "unknown");
    const value = decision.valuation.valueCents;
    console.log(
      `${scenario.padEnd(18)} ${decision.outcome.padEnd(24)} value=${value === null ? "-" : `$${formatUsdCents(value)}`} ` +
        `invoice=${decision.allocation?.invoiceNumber ?? "-"} approval=${decision.humanApprovalRequired} [${decision.reasonCodes.join(",")}]`,
    );
  }
  for (const [name, run] of [
    ["run2_idempotent", run2],
    ["run3_duplicate", run3],
    ["run4_stale", run4],
    ["run5_unpriced", run5],
  ] as const) {
    console.log(`${name.padEnd(16)} ${[...new Set(run.decisions.map((d) => d.outcome))].join(", ")}`);
  }
  console.log(`conservation: ${JSON.stringify(conservation(run1, valuations))}`);
}

await main();

