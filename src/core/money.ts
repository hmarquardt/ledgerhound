/**
 * Integer money primitives for LedgerHound.
 *
 * PRODUCT CONSTRAINT: no binary floating point is permitted in the accounting
 * path. Every monetary quantity is an integer in a declared minor unit:
 *
 *   - Invoice amounts: USD cents            (decimals = 2)
 *   - Token amounts:   token base units     (decimals = mint decimals, e.g. 6)
 *   - Market prices:   USD micro-units      (decimals = 6) -> 1 USD = 1_000_000
 *   - Valuations:      USD micro-units      (decimals = 6)
 *
 * Float values returned by external price APIs are converted once, at the
 * boundary, by exact decimal-string parsing. After that boundary nothing in
 * LedgerHound multiplies floats. This keeps results reproducible: the same
 * inputs always produce byte-identical outputs.
 */

/** One whole USD unit expressed in micro-USD (6 decimal places). */
export const USD_SCALE = 6;

/** One whole USD unit expressed in cents (2 decimal places). */
export const CENTS_SCALE = 2;

export class MoneyError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "MoneyError";
    this.code = code;
  }
}

const DECIMAL_RE = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/;

/**
 * Exact decimal string -> scaled integer.
 *
 * @param value    non-negative decimal string, e.g. "1250.75", "0.000001"
 * @param scale    number of decimal places in the result
 * @param mode     "reject" -> more than `scale` significant decimals is an error
 *                 "round-half-up" -> excess decimals are rounded half-up
 *
 * Scientific notation, signs, whitespace padding, leading zeros and empty
 * fraction parts are rejected rather than coerced: a silently coerced amount is
 * a financial bug.
 */
export function parseDecimal(
  value: string,
  scale: number,
  mode: "reject" | "round-half-up" = "reject",
): bigint {
  if (typeof value !== "string") {
    throw new MoneyError("invalid_type", "decimal value must be a string");
  }
  const match = DECIMAL_RE.exec(value);
  if (!match) {
    throw new MoneyError("invalid_decimal", `not a plain non-negative decimal: ${value}`);
  }
  const whole = match[1] as string;
  const fraction = match[2] ?? "";

  if (fraction.length > scale) {
    if (mode === "reject") {
      throw new MoneyError(
        "too_many_decimals",
        `${value} has ${fraction.length} decimals but scale is ${scale}`,
      );
    }
    const keep = fraction.slice(0, scale);
    const nextDigit = Number(fraction.charAt(scale));
    let result = BigInt(whole + keep.padEnd(scale, "0"));
    if (nextDigit >= 5) result += 1n;
    return result;
  }

  return BigInt(whole + fraction.padEnd(scale, "0"));
}

/** Scaled integer -> canonical decimal string (always emits `scale` decimals). */
export function formatDecimal(value: bigint, scale: number): string {
  if (value < 0n) throw new MoneyError("negative", "formatDecimal expects a non-negative value");
  if (scale === 0) return value.toString();
  const digits = value.toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale);
  return `${whole}.${fraction}`;
}

export interface MulDivResult {
  readonly quotient: bigint;
  readonly remainder: bigint;
  readonly rounded: bigint;
}

/**
 * (value * numerator) / denominator with explicit half-up rounding and the
 * remainder preserved for disclosure. Used for every token -> USD conversion.
 */
export function mulDiv(value: bigint, numerator: bigint, denominator: bigint): MulDivResult {
  if (denominator <= 0n) throw new MoneyError("invalid_denominator", "denominator must be positive");
  if (value < 0n) throw new MoneyError("negative", "mulDiv expects a non-negative value");
  if (numerator < 0n) throw new MoneyError("negative", "mulDiv expects a non-negative numerator");
  const product = value * numerator;
  const quotient = product / denominator;
  const remainder = product % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  return { quotient, remainder, rounded };
}

/**
 * Convert a token amount in base units to micro-USD given a price in micro-USD
 * per whole token. `10^decimals` scaling is explicit so no implicit unit
 * confusion is possible at the call site.
 */
export function tokenToUsdMicros(
  amountMinor: bigint,
  tokenDecimals: number,
  priceUsdMicrosPerToken: bigint,
): MulDivResult {
  const denominator = 10n ** BigInt(tokenDecimals);
  return mulDiv(amountMinor, priceUsdMicrosPerToken, denominator);
}

/** micro-USD -> USD cents, half-up, remainder disclosed. */
export function usdMicrosToCents(usdMicros: bigint): MulDivResult {
  return mulDiv(usdMicros, 1n, 10_000n);
}

/** USD cents -> micro-USD (exact, lossless). */
export function centsToUsdMicros(cents: bigint): bigint {
  return cents * 10_000n;
}

/** Canonical USD rendering of a cents amount, e.g. 125075n -> "1250.75". */
export function formatUsdCents(cents: bigint): string {
  return formatDecimal(cents, CENTS_SCALE);
}

/** Canonical USD rendering of a micro-USD amount, e.g. 1250750000n -> "1250.750000". */
export function formatUsdMicros(micros: bigint): string {
  return formatDecimal(micros, USD_SCALE);
}
