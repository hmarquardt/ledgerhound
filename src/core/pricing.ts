/**
 * Deterministic valuation.
 *
 * Rule: LedgerHound never "estimates" a market value. It either finds price
 * evidence close enough to the payment timestamp, or it records that the
 * payment is unvalued and blocks the accounting change. An unpriced payment
 * shows up as an exception for a human or an agent to investigate — it is never
 * quietly assumed to be worth something.
 */

import { tokenToUsdMicros, usdMicrosToCents } from "./money.ts";
import { confirmationIsSufficient, findAcceptedMint } from "./policy.ts";
import type { MerchantPolicy } from "./policy.ts";
import type { PriceEvidence, PriceSource, TransferFact, Valuation } from "./types.ts";

/**
 * THE SINGLE FLOAT BOUNDARY IN LEDGERHOUND.
 *
 * JSON has no decimal type, so an upstream price arrives as an IEEE-754 double.
 * We convert it exactly once — to integer micro-USD — and tag the result with
 * the rounding that occurred. Nothing downstream multiplies floats.
 */
export function usdMicrosFromJsonNumber(value: unknown): bigint {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`price must be a finite non-negative number, received ${String(value)}`);
  }
  if (value > 1e12) {
    throw new RangeError(`price ${value} exceeds plausible range`);
  }
  return BigInt(Math.round(value * 1_000_000));
}

export interface PriceSample {
  /** Unix seconds the sample is stamped with by the price source. */
  readonly asOfUnix: number;
  /** USD micro-units per whole token. */
  readonly priceUsdMicros: bigint;
}

export interface PriceSeries {
  readonly source: PriceSource;
  readonly sourceRef: string;
  readonly assetId: string;
  readonly samples: readonly PriceSample[];
  readonly retrievedAtUnix: number;
  /** Observed spacing between samples, in seconds (0 when < 2 samples). */
  readonly granularitySeconds: number;
}

export type SelectedPrice =
  | { readonly kind: "selected"; readonly sample: PriceSample; readonly skewSeconds: number }
  | {
      readonly kind: "unavailable" | "stale" | "asset_mismatch";
      readonly detail: string;
    };

export function selectPriceSample(
  series: PriceSeries | null,
  assetId: string,
  blockTimeUnix: number,
  maxSkewSeconds: number,
): SelectedPrice {
  if (!series || series.samples.length === 0) {
    return { kind: "unavailable", detail: "no price samples were retrieved for this asset" };
  }
  if (series.assetId !== assetId) {
    return {
      kind: "asset_mismatch",
      detail: `price series is for ${series.assetId}, transfer requires ${assetId}`,
    };
  }
  let best: PriceSample | null = null;
  let bestSkew = Number.POSITIVE_INFINITY;
  for (const sample of series.samples) {
    const skew = Math.abs(sample.asOfUnix - blockTimeUnix);
    // Tie-break deterministically: earliest sample wins on equal skew.
    if (skew < bestSkew || (skew === bestSkew && best !== null && sample.asOfUnix < best.asOfUnix)) {
      best = sample;
      bestSkew = skew;
    }
  }
  if (best === null) {
    return { kind: "unavailable", detail: "no usable price sample" };
  }
  if (bestSkew > maxSkewSeconds) {
    return {
      kind: "stale",
      detail: `nearest price sample is ${bestSkew}s from payment time, limit is ${maxSkewSeconds}s`,
    };
  }
  return { kind: "selected", sample: best, skewSeconds: bestSkew };
}

/** Guards run in a fixed order so every outcome traces to exactly one path. */
export function valueTransfer(
  fact: TransferFact,
  policy: MerchantPolicy,
  series: PriceSeries | null,
  nowUnix: number,
): Valuation {
  const accepted = findAcceptedMint(policy, fact.mint);
  if (!accepted) {
    const rendered = fact.mint.kind === "spl" ? fact.mint.address : "native:SOL";
    return unpriced(
      "unsupported_mint",
      `mint ${rendered} is not accepted by policy ${policy.policyId}`,
    );
  }

  if (!confirmationIsSufficient(fact.confirmationStatus, policy.minimumConfirmation)) {
    return unpriced(
      "unconfirmed",
      `confirmation status ${fact.confirmationStatus} is below required ${policy.minimumConfirmation}`,
    );
  }

  if (fact.blockTime === null) {
    return unpriced(
      "missing_block_time",
      "transaction has no block time; time-of-payment valuation is impossible",
    );
  }

  if (accepted.method === "issuer_peg_usd") {
    // A declared peg is policy, not a market observation. The evidence is
    // labelled accordingly so nobody mistakes it for a CoinGecko quote.
    const price: PriceEvidence = {
      source: "issuer_peg",
      sourceRef: `policy:${policy.policyId}#issuer-peg:${accepted.symbol}`,
      priceUsdMicros: 1_000_000n,
      asOfUnix: fact.blockTime,
      retrievedAtUnix: nowUnix,
      skewSeconds: 0,
      note: `${accepted.symbol} is valued at a declared 1.000000 USD issuer peg; no market data was queried`,
    };
    return finalize(fact, accepted.mint.decimals, price, "peg valuation, exact to the micro-USD");
  }

  const assetId = accepted.priceAssetId;
  if (!assetId) {
    return unpriced(
      "price_unavailable",
      `${accepted.symbol} is configured for market pricing but declares no asset id`,
    );
  }

  const selected = selectPriceSample(series, assetId, fact.blockTime, policy.priceMaxSkewSeconds);
  if (selected.kind !== "selected") {
    const code =
      selected.kind === "stale"
        ? "price_stale"
        : selected.kind === "asset_mismatch"
          ? "price_asset_mismatch"
          : "price_unavailable";
    return unpriced(code, selected.detail);
  }

  const retrievedAtUnix = series === null ? nowUnix : series.retrievedAtUnix;
  const evidenceAgeSeconds = nowUnix - retrievedAtUnix;
  if (evidenceAgeSeconds > policy.priceMaxAgeSeconds) {
    return unpriced(
      "price_stale",
      `price evidence was retrieved ${evidenceAgeSeconds}s ago, limit is ${policy.priceMaxAgeSeconds}s`,
    );
  }
  if (series === null) {
    return unpriced("price_unavailable", "no price series supplied");
  }

  const price: PriceEvidence = {
    source: series.source,
    sourceRef: series.sourceRef,
    priceUsdMicros: selected.sample.priceUsdMicros,
    asOfUnix: selected.sample.asOfUnix,
    retrievedAtUnix,
    skewSeconds: selected.skewSeconds,
    note: `nearest ${series.granularitySeconds}s-granularity sample to the payment block time`,
  };
  return finalize(
    fact,
    accepted.mint.decimals,
    price,
    `market valuation from ${series.samples.length} samples, ${selected.skewSeconds}s skew`,
  );
}

function unpriced(reasonCode: Valuation["reasonCode"], detail: string): Valuation {
  return {
    status: "unpriced",
    valueUsdMicros: null,
    valueCents: null,
    price: null,
    reasonCode,
    detail,
  };
}

function finalize(
  fact: TransferFact,
  decimals: number,
  price: PriceEvidence,
  detail: string,
): Valuation {
  const micros = tokenToUsdMicros(fact.amountMinor, decimals, price.priceUsdMicros);
  const cents = usdMicrosToCents(micros.rounded);
  return {
    status: "valued",
    valueUsdMicros: micros.rounded,
    valueCents: cents.rounded,
    price,
    reasonCode: "price_ok",
    detail: `${detail}; ${micros.rounded} micro-USD (remainder ${micros.remainder} of 1e${decimals})`,
  };
}
