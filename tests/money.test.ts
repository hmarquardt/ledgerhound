import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MoneyError,
  centsToUsdMicros,
  formatDecimal,
  formatUsdCents,
  mulDiv,
  parseDecimal,
  tokenToUsdMicros,
  usdMicrosToCents,
} from "../src/core/money.ts";

test("parseDecimal handles exact and boundary inputs", () => {
  assert.equal(parseDecimal("0", 6), 0n);
  assert.equal(parseDecimal("1", 6), 1_000_000n);
  assert.equal(parseDecimal("1250.75", 6), 1_250_750_000n);
  assert.equal(parseDecimal("0.000001", 6), 1n);
  assert.equal(parseDecimal("1250.75", 2), 125_075n);
});

test("parseDecimal rejects anything it would have to guess at", () => {
  const bad = ["", "1e6", "-5", "+5", ".5", "5.", " 5", "5 ", "01.5", "1.2.3", "abc", "NaN"];
  for (const value of bad) {
    assert.throws(() => parseDecimal(value, 6), MoneyError, `expected rejection of ${JSON.stringify(value)}`);
  }
});

test("parseDecimal refuses silent precision loss unless explicitly allowed", () => {
  assert.throws(() => parseDecimal("0.0000001", 6), MoneyError);
  assert.equal(parseDecimal("0.0000001", 6, "round-half-up"), 0n);
  assert.equal(parseDecimal("0.0000005", 6, "round-half-up"), 1n);
  assert.equal(parseDecimal("1.2345678", 6, "round-half-up"), 1_234_568n);
});

test("formatDecimal always emits the declared scale", () => {
  assert.equal(formatDecimal(0n, 2), "0.00");
  assert.equal(formatDecimal(125_075n, 2), "1250.75");
  assert.equal(formatDecimal(5n, 6), "0.000005");
  assert.equal(formatDecimal(7n, 0), "7");
  assert.throws(() => formatDecimal(-1n, 2), MoneyError);
});

test("mulDiv rounds half-up and discloses the remainder", () => {
  const exact = mulDiv(10n, 3n, 2n);
  assert.deepEqual(exact, { quotient: 15n, remainder: 0n, rounded: 15n });

  const halfUp = mulDiv(1n, 1n, 2n);
  assert.deepEqual(halfUp, { quotient: 0n, remainder: 1n, rounded: 1n });

  const down = mulDiv(1n, 1n, 3n);
  assert.deepEqual(down, { quotient: 0n, remainder: 1n, rounded: 0n });

  assert.throws(() => mulDiv(1n, 1n, 0n), MoneyError);
  assert.throws(() => mulDiv(-1n, 1n, 1n), MoneyError);
});

test("tokenToUsdMicros converts 6-decimal dollars 1:1 with micro-USD", () => {
  // 1250.750000 tokens at exactly 1.000000 USD
  const result = tokenToUsdMicros(1_250_750_000n, 6, 1_000_000n);
  assert.equal(result.rounded, 1_250_750_000n);
  assert.equal(result.remainder, 0n);
  assert.equal(usdMicrosToCents(result.rounded).rounded, 125_075n);
});

test("tokenToUsdMicros is exact for lamport-scale SOL amounts", () => {
  // Real Phase 0 evidence: 0.083131019 SOL at 60.146021 USD/SOL.
  const result = tokenToUsdMicros(83_131_019n, 9, 60_146_021n);
  assert.equal(result.rounded, 5_000_000n);
  assert.equal(result.remainder, 14_525_399n);
  assert.equal(usdMicrosToCents(result.rounded).rounded, 500n);
});

test("cents and micro-USD round-trip without loss", () => {
  for (const cents of [0n, 1n, 99n, 100n, 125_075n, 999_999_999n]) {
    assert.equal(usdMicrosToCents(centsToUsdMicros(cents)).rounded, cents);
  }
  assert.equal(formatUsdCents(125_075n), "1250.75");
});

test("no float drift: exact large-value arithmetic", () => {
  // 0.1 + 0.2 style problems do not exist in this representation.
  const tenth = parseDecimal("0.1", 6);
  const fifth = parseDecimal("0.2", 6);
  assert.equal(tenth + fifth, parseDecimal("0.3", 6));
  assert.equal(tenth * 3n, parseDecimal("0.3", 6));
});
