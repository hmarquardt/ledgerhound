import assert from "node:assert/strict";
import { test } from "node:test";
import type { MerchantPolicy } from "../src/core/policy.ts";
import { selectPriceSample, usdMicrosFromJsonNumber, valueTransfer } from "../src/core/pricing.ts";
import type { PriceSeries } from "../src/core/pricing.ts";
import type { TransferFact } from "../src/core/types.ts";

const NOW = 1_796_760_264;

function series(samples: Array<[number, number]>, overrides: Partial<PriceSeries> = {}): PriceSeries {
  return {
    source: "coingecko",
    sourceRef: "coingecko:pro-api:/coins/solana/market_chart/range",
    assetId: "solana",
    samples: samples.map(([asOfUnix, price]) => ({ asOfUnix, priceUsdMicros: BigInt(price) })),
    retrievedAtUnix: NOW,
    granularitySeconds: 300,
    ...overrides,
  };
}

function policy(overrides: Partial<MerchantPolicy> = {}): MerchantPolicy {
  return {
    policyId: "p",
    network: "devnet",
    acceptedMints: [
      {
        mint: { kind: "native", symbol: "SOL", decimals: 9 },
        symbol: "SOL",
        method: "market_price",
        priceAssetId: "solana",
      },
      {
        mint: { kind: "spl", address: "UsdcMint", decimals: 6, symbol: null },
        symbol: "USDC",
        method: "issuer_peg_usd",
        priceAssetId: null,
      },
    ],
    priceMaxSkewSeconds: 600,
    priceMaxAgeSeconds: 3600,
    minimumConfirmation: "confirmed",
    autoApplyUnreferenced: false,
    unreferencedCandidateWindowCents: 100n,
    defaultSettlementToleranceCents: 0n,
    ...overrides,
  };
}

function solFact(overrides: Partial<TransferFact> = {}): TransferFact {
  return {
    ingestKey: "k",
    transferIndex: 0,
    network: "devnet",
    signature: "sig",
    slot: 1,
    blockTime: 1_796_759_936,
    confirmationStatus: "confirmed",
    feePayer: "payer",
    fromAccount: "a",
    fromOwner: "a",
    toAccount: "b",
    toOwner: "b",
    mint: { kind: "native", symbol: "SOL", decimals: 9 },
    amountMinor: 83_131_019n,
    decimals: 9,
    referenceCandidates: [],
    memo: null,
    evidence: {
      instructionIndex: 0,
      instructionType: "system.transfer",
      program: "system",
      tokenAccountIndex: null,
    },
    ...overrides,
  };
}

test("JSON price conversion is the single documented float boundary", () => {
  assert.equal(usdMicrosFromJsonNumber(60.146021), 60_146_021n);
  assert.equal(usdMicrosFromJsonNumber(0.000001), 1n);
  assert.equal(usdMicrosFromJsonNumber(1), 1_000_000n);
  assert.throws(() => usdMicrosFromJsonNumber(-1));
  assert.throws(() => usdMicrosFromJsonNumber("60.1"));
  assert.throws(() => usdMicrosFromJsonNumber(Number.NaN));
  assert.throws(() => usdMicrosFromJsonNumber(1e15));
});

test("selectPriceSample picks the nearest sample and reports the skew", () => {
  const selected = selectPriceSample(
    series([
      [1_796_759_700, 60_000_000],
      [1_796_760_000, 60_146_021],
      [1_796_760_300, 60_200_000],
    ]),
    "solana",
    1_796_759_936,
    600,
  );
  assert.equal(selected.kind, "selected");
  if (selected.kind !== "selected") return;
  assert.equal(selected.sample.asOfUnix, 1_796_760_000);
  assert.equal(selected.skewSeconds, 64);
});

test("selectPriceSample breaks ties toward the earlier sample", () => {
  const selected = selectPriceSample(series([[1_000, 5_000_000], [1_200, 6_000_000]]), "solana", 1_100, 600);
  assert.equal(selected.kind, "selected");
  if (selected.kind !== "selected") return;
  assert.equal(selected.sample.asOfUnix, 1_000);
});

test("selectPriceSample refuses stale, missing and mismatched evidence", () => {
  assert.equal(selectPriceSample(series([[1_000, 5_000_000]]), "solana", 10_000, 600).kind, "stale");
  assert.equal(selectPriceSample(null, "solana", 1_000, 600).kind, "unavailable");
  assert.equal(selectPriceSample(series([]), "solana", 1_000, 600).kind, "unavailable");
  assert.equal(selectPriceSample(series([[1_000, 5_000_000]]), "bitcoin", 1_000, 600).kind, "asset_mismatch");
});

test("SOL transfer is valued from historical evidence at the payment timestamp", () => {
  const valuation = valueTransfer(
    solFact(),
    policy(),
    series([
      [1_796_759_700, 60_000_000],
      [1_796_760_000, 60_146_021],
    ]),
    NOW,
  );
  assert.equal(valuation.status, "valued");
  assert.equal(valuation.valueCents, 500n);
  assert.equal(valuation.valueUsdMicros, 5_000_000n);
  assert.equal(valuation.price?.source, "coingecko");
  assert.equal(valuation.price?.skewSeconds, 64);
});

test("stale price evidence blocks valuation instead of guessing", () => {
  const stale = valueTransfer(solFact(), policy(), series([[1_796_000_000, 60_000_000]]), NOW);
  assert.equal(stale.status, "unpriced");
  assert.equal(stale.reasonCode, "price_stale");
  assert.equal(stale.valueCents, null);

  const tooOld = valueTransfer(
    solFact(),
    policy(),
    series([[1_796_759_936, 60_146_021]], { retrievedAtUnix: NOW - 7_200 }),
    NOW,
  );
  assert.equal(tooOld.reasonCode, "price_stale");

  const absent = valueTransfer(solFact(), policy(), null, NOW);
  assert.equal(absent.reasonCode, "price_unavailable");
});

test("confirmation and block time are prerequisites for any valuation", () => {
  const unconfirmed = valueTransfer(
    solFact({ confirmationStatus: "processed" }),
    policy(),
    series([[1_796_759_936, 60_146_021]]),
    NOW,
  );
  assert.equal(unconfirmed.reasonCode, "unconfirmed");

  const noTime = valueTransfer(solFact({ blockTime: null }), policy(), null, NOW);
  assert.equal(noTime.reasonCode, "missing_block_time");
});

test("unsupported mints are rejected before any price work happens", () => {
  const valuation = valueTransfer(
    solFact({ mint: { kind: "spl", address: "UnknownMint", decimals: 9, symbol: null } }),
    policy(),
    series([[1_796_759_936, 60_146_021]]),
    NOW,
  );
  assert.equal(valuation.status, "unpriced");
  assert.equal(valuation.reasonCode, "unsupported_mint");
  assert.match(valuation.detail ?? "", /not accepted by policy/);
});

test("a declared peg is labelled as policy, not as a market observation", () => {
  const valuation = valueTransfer(
    solFact({
      mint: { kind: "spl", address: "UsdcMint", decimals: 6, symbol: null },
      amountMinor: 1_250_750_000n,
      decimals: 6,
    }),
    policy(),
    null,
    NOW,
  );
  assert.equal(valuation.status, "valued");
  assert.equal(valuation.valueCents, 125_075n);
  assert.equal(valuation.price?.source, "issuer_peg");
  assert.match(valuation.price?.note ?? "", /declared 1\.000000 USD issuer peg/);
});
