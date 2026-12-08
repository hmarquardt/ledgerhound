/**
 * Phase 1 follow-up regressions.
 *
 * Three things Phase 2 depends on, pinned so they cannot quietly regress:
 *
 *  1. the one-cent SOL shortfall from Phase 0 is reproducible *from the committed
 *     evidence* using the shipped money functions — not from a number in a report;
 *  2. a self-issued Devnet token can never be labelled USDC, whatever it is called;
 *  3. an unallocated receipt and an invoice overpayment are different things and are
 *     counted separately, with their sum equal to the conservation gap.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { tokenToUsdMicros, usdMicrosToCents } from "../src/core/money.ts";
import { selectPriceSample, usdMicrosFromJsonNumber } from "../src/core/pricing.ts";
import { labelAsset, USDC_MINTS } from "../src/core/assets.ts";
import { classifyReceipt, receiptBreakdown } from "../src/core/receipts.ts";
import type { PriceSeries } from "../src/core/pricing.ts";

// ---------------------------------------------------------------------------
// 1. The one-cent discrepancy
// ---------------------------------------------------------------------------

interface PricingEvidence {
  payment: { signature: string; blockTime: number; lamports: string };
  endpoint: { host: string; path: string };
  observed: { samples: Array<{ asOfUnix: number; priceUsd: number }>; granularitySeconds: number };
}

test("the Phase 0 one-cent shortfall is reproducible from committed evidence", () => {
  const evidence = JSON.parse(readFileSync("evidence/phase0/pricing.json", "utf8")) as PricingEvidence;
  const series: PriceSeries = {
    source: "coingecko",
    sourceRef: `coingecko:${evidence.endpoint.host}:${evidence.endpoint.path}`,
    assetId: "solana",
    samples: evidence.observed.samples.map((sample) => ({
      asOfUnix: sample.asOfUnix,
      priceUsdMicros: usdMicrosFromJsonNumber(sample.priceUsd),
    })),
    retrievedAtUnix: evidence.observed.samples.at(-1)?.asOfUnix ?? 0,
    granularitySeconds: evidence.observed.granularitySeconds,
  };

  const selected = selectPriceSample(series, "solana", evidence.payment.blockTime, 600);
  assert.equal(selected.kind, "selected");

  const micros = tokenToUsdMicros(BigInt(evidence.payment.lamports), 9, selected.sample.priceUsdMicros);
  assert.equal(selected.sample.priceUsdMicros, 60_019_018n, "nearest sample to the block time");
  assert.equal(micros.rounded, 4_989_442n, "0.083131019 SOL at 60.019018 USD = 4,989,442 µUSD");
  assert.equal(micros.remainder, 125_719_342n, "the disclosed remainder is stable");

  const cents = usdMicrosToCents(micros.rounded);
  assert.equal(cents.rounded, 499n, "the ledger records 499 cents");

  // 500 cents was due, so the residual is exactly one cent. It comes from the price
  // moving between samples, not from the token quantity or the invoice amount.
  const fasterSample = series.samples.find((sample) => sample.priceUsdMicros === 60_146_021n);
  assert.ok(fasterSample, "the earlier sample is the one that would have covered the invoice");
  const fasterMicros = tokenToUsdMicros(BigInt(evidence.payment.lamports), 9, fasterSample.priceUsdMicros);
  assert.equal(usdMicrosToCents(fasterMicros.rounded).rounded, 500n);
  assert.equal(500n - cents.rounded, 1n, "the discrepancy is one cent and nothing else");

  const deltaMicros = 5_000_000n - micros.rounded;
  assert.equal(deltaMicros, 10_558n, "the gap is the price delta, not an extra rounding step");
  assert.ok(deltaMicros < 20_000n, "less than two cents of price movement");
});

// ---------------------------------------------------------------------------
// 2. Asset labelling
// ---------------------------------------------------------------------------

const SELF_ISSUED = "21iBJv1vsZc2DNFZ8PWZf5NLzND9CGAmQX9ZDXZGw2Lj";
const IMPOSTOR = "3v2GntHW7tFjHFhJrL2V4dExMoyyAK7wrbVpNdj3fb4B";

test("a self-issued Devnet token is never labelled USDC, even when it claims the symbol", () => {
  const labelled = labelAsset(`spl:${SELF_ISSUED}`, "devnet", "USDC");
  assert.equal(labelled.isGenuineUsdc, false);
  assert.equal(labelled.carriesMonetaryValue, false);
  assert.equal(labelled.isSelfIssuedOrUnknown, true);
  assert.doesNotMatch(labelled.displayName.trim().toUpperCase(), /^USDC$/);
  assert.match(labelled.note, /must not be presented as USDC/);

  const impostor = labelAsset(`spl:${IMPOSTOR}`, "devnet", "USDC");
  assert.equal(impostor.isGenuineUsdc, false);
  assert.equal(impostor.carriesMonetaryValue, false);

  const genuineDevnet = labelAsset(`spl:${USDC_MINTS.devnet[0]}`, "devnet", null);
  assert.equal(genuineDevnet.displayName, "USDC");
  assert.equal(genuineDevnet.isGenuineUsdc, true);
  assert.equal(genuineDevnet.carriesMonetaryValue, false, "Devnet USDC is test money");

  assert.equal(labelAsset(`spl:${USDC_MINTS.devnet[0]}`, "mainnet-beta").isGenuineUsdc, false);

  const sol = labelAsset("native:SOL", "devnet");
  assert.equal(sol.isGenuineUsdc, false);
  assert.equal(sol.carriesMonetaryValue, false);
});

// ---------------------------------------------------------------------------
// 3. Unallocated receipts versus overpayments
// ---------------------------------------------------------------------------

test("an unallocated receipt is distinguished from an invoice overpayment", () => {
  const parked = classifyReceipt({ valueCents: 30000n, allocatedCents: null });
  assert.equal(parked.kind, "unallocated_receipt");
  assert.equal(parked.excessCents, 30000n);
  assert.equal(parked.needsAttention, true);

  const overpaid = classifyReceipt({ valueCents: 30000n, allocatedCents: 20000n, invoiceRemainingCents: 0n });
  assert.equal(overpaid.kind, "overpayment");
  assert.equal(overpaid.excessCents, 10000n);

  assert.equal(classifyReceipt({ valueCents: 20000n, allocatedCents: 20000n, invoiceRemainingCents: 0n }).kind, "settled");
  assert.equal(classifyReceipt({ valueCents: 5000n, allocatedCents: 5000n, invoiceRemainingCents: 5000n }).kind, "partial");
  assert.equal(classifyReceipt({ valueCents: null, allocatedCents: null }).kind, "unvalued");

  const breakdown = receiptBreakdown([
    { valueCents: 30000n, allocatedCents: null },
    { valueCents: 125075n, allocatedCents: null },
    { valueCents: 30000n, allocatedCents: 20000n, invoiceRemainingCents: 0n },
    { valueCents: 20000n, allocatedCents: 20000n, invoiceRemainingCents: 0n },
  ]);
  assert.equal(breakdown.unallocatedReceiptCents, 155075n);
  assert.equal(breakdown.overpaymentCents, 10000n);
  assert.equal(breakdown.excessCents, 165075n);
  assert.equal(
    breakdown.unallocatedReceiptCents + breakdown.overpaymentCents,
    breakdown.excessCents,
    "the two components explain the whole conservation gap",
  );
});
