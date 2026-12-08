/**
 * Capture CoinGecko price evidence for the Phase 0 Devnet transactions.
 *
 * What this does:
 *   1. reads the account-level usage meter before and after;
 *   2. fetches historical SOL/USD samples around the SOL payment's block time;
 *   3. probes an endpoint that cannot answer for that window, to document the
 *      failure mode rather than assume it;
 *   4. writes evidence/phase0/pricing.json including the exact request, the
 *      granularity actually returned, the chosen sample and the credits spent.
 *
 * Devnet SOL is not real SOL. Applying a market price to a Devnet balance is a
 * simulated reference valuation and is labelled as such everywhere.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { CoinGeckoClient, isoFromUnix } from "../../src/core/coingecko.ts";
import { EVIDENCE_DIR, readJson, writeJson } from "../devnet-sim/lib.ts";

interface VerifiedTransaction {
  readonly scenario: string;
  readonly signature: string;
  readonly blockTime: number | null;
  readonly blockTimeIso: string | null;
  readonly amountMinor: string;
  readonly assetKey?: string;
}

const PRICING_PATH = join(EVIDENCE_DIR, "pricing.json");

async function main(): Promise<void> {
  const apiKey = process.env.COINGECKO_API_KEY;
  if (!apiKey) throw new Error("COINGECKO_API_KEY must be exported for this step");

  const txPath = join(EVIDENCE_DIR, "transactions.json");
  if (!existsSync(txPath)) throw new Error("run `npm run devnet:verify` first");
  const ledger = readJson<{ transactions: VerifiedTransaction[] }>(txPath);
  const solPayment = ledger.transactions.find((entry) => entry.scenario === "sol-valued");
  if (!solPayment || solPayment.blockTime === null) {
    throw new Error("no sol-valued transaction with a block time in the evidence ledger");
  }

  const client = new CoinGeckoClient({ apiKey, host: "pro-api.coingecko.com" });
  const before = await client.keyStatus();
  console.log(
    `usage before: plan=${before.plan} limit=${before.monthlyCreditLimit} used=${before.monthlyCallsUsed} remaining=${before.monthlyCallsRemaining}`,
  );

  // A window centred on the payment instant. CoinGecko picks the granularity.
  const from = solPayment.blockTime - 900;
  const to = solPayment.blockTime + 900;
  const chart = await client.marketChartRange("solana", from, to);
  console.log(
    `market_chart/range: ${chart.series.samples.length} samples, ${chart.series.granularitySeconds}s granularity, HTTP ${chart.usage.httpStatus}`,
  );

  // Deliberate failure-mode probe: a window far in the past is not needed here,
  // so instead ask for an asset that does not exist and record what comes back.
  let unavailableProbe: Record<string, unknown>;
  try {
    await client.marketChartRange("ledgerhound-nonexistent-asset", from, to);
    unavailableProbe = { outcome: "unexpected_success", note: "endpoint answered for an unknown coin id" };
  } catch (error) {
    unavailableProbe = {
      outcome: "error",
      message: error instanceof Error ? error.message : String(error),
      interpretation:
        "An unknown coin id fails loudly. LedgerHound treats this as price_unavailable and blocks the accounting change rather than substituting a guess.",
    };
  }

  const after = await client.keyStatus();
  console.log(
    `usage after: used=${after.monthlyCallsUsed} remaining=${after.monthlyCallsRemaining}`,
  );

  writeJson(PRICING_PATH, {
    purpose: "Historical SOL/USD price evidence for the Phase 0 Devnet SOL payment",
    networkOfPayment: "devnet",
    createdAt: new Date().toISOString(),
    // The evidence capture instant is recorded here so the reconciliation proof
    // can use it as its clock. That makes the proof reproducible: a rebuild cites
    // when the evidence was captured, not when the rebuild happened to run.
    retrievedAtUnix: chart.series.retrievedAtUnix,
    disclaimer:
      "Devnet SOL is not real SOL. A market price applied to a Devnet transfer is a simulated reference valuation, not an execution price.",
    payment: {
      signature: solPayment.signature,
      blockTime: solPayment.blockTime,
      blockTimeIso: solPayment.blockTimeIso,
      lamports: solPayment.amountMinor,
    },
    endpoint: {
      host: chart.request.host,
      path: chart.request.path,
      authHeader: "x-cg-pro-api-key",
      requestedFrom: isoFromUnix(from),
      requestedTo: isoFromUnix(to),
      requestedFromUnix: from,
      requestedToUnix: to,
    },
    observed: {
      httpStatus: chart.usage.httpStatus,
      samplesReturned: chart.request.samplesReturned,
      granularitySeconds: chart.series.granularitySeconds,
      firstSampleIso: chart.series.samples[0]
        ? isoFromUnix(chart.series.samples[0].asOfUnix)
        : null,
      lastSampleIso: chart.series.samples.at(-1)
        ? isoFromUnix(chart.series.samples.at(-1)!.asOfUnix)
        : null,
      samples: chart.series.samples.map((sample) => ({
        asOfUnix: sample.asOfUnix,
        asOfIso: isoFromUnix(sample.asOfUnix),
        priceUsdMicros: sample.priceUsdMicros.toString(),
        priceUsd: Number(sample.priceUsdMicros) / 1e6,
      })),
    },
    unavailableProbe,
    credits: {
      pricingCallsThisRun: client.usage.length,
      requested: client.usage,
      meterBefore: { ...before, usage: undefined },
      meterAfter: { ...after, usage: undefined },
      deltaMonthlyCalls: after.monthlyCallsUsed - before.monthlyCallsUsed,
    },
  });

  console.log(`pricing evidence written to ${PRICING_PATH}`);
}

await main();