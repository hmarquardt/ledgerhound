/**
 * Merchant reconciliation policy.
 *
 * Policy is data, not model output. Every threshold that can change an
 * accounting outcome lives here, is versioned by `policyId`, and is evaluated by
 * deterministic code. The AI agent (Phase 2) may only *recommend*; it cannot
 * choose a different policy or bypass these guards.
 */

import type { MintRef, Network } from "./types.ts";
import { mintKey } from "./types.ts";

export type ValuationMethod =
  /** Treated as exactly 1.000000 USD by an explicit, disclosed issuer-peg decision. */
  | "issuer_peg_usd"
  /** Requires CoinGecko market price evidence at the payment timestamp. */
  | "market_price";

export interface AcceptedMint {
  readonly mint: MintRef;
  readonly symbol: string;
  readonly method: ValuationMethod;
  /** CoinGecko coin id used when `method === "market_price"`. */
  readonly priceAssetId: string | null;
}

export interface MerchantPolicy {
  readonly policyId: string;
  readonly network: Network;
  readonly acceptedMints: readonly AcceptedMint[];
  /** Max |price.asOfUnix - transfer.blockTime| accepted for a valuation. */
  readonly priceMaxSkewSeconds: number;
  /** Max age of retrieved price evidence at reconciliation time. */
  readonly priceMaxAgeSeconds: number;
  /** Only `confirmed` or `finalized` transfers may change invoice state. */
  readonly minimumConfirmation: "confirmed" | "finalized";
  /**
   * Unreferenced payments are NEVER auto-allocated. They are recorded against
   * the merchant and escalated. Kept as an explicit flag so the decision is
   * visible in code review rather than implied.
   */
  readonly autoApplyUnreferenced: false;
  /** Candidate window for unreferenced payments, in USD cents. */
  readonly unreferencedCandidateWindowCents: bigint;
  /**
   * Default shortfall (USD cents) stamped onto new invoices as acceptable
   * settlement. New invoices copy this value, so changing the policy later cannot
   * re-settle an invoice that was already issued.
   */
  readonly defaultSettlementToleranceCents: bigint;
}

/**
 * Hard ceiling on settlement tolerance. Above this, a "settled" invoice would hide
 * a discrepancy material enough that a human must decide, so the policy is refused
 * rather than trusted.
 */
export const MAX_SETTLEMENT_TOLERANCE_CENTS = 5000n;

export class PolicyError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "PolicyError";
    this.code = code;
  }
}

export function findAcceptedMint(
  policy: MerchantPolicy,
  mint: MintRef,
): AcceptedMint | null {
  const key = mintKey(mint);
  for (const accepted of policy.acceptedMints) {
    if (mintKey(accepted.mint) === key) return accepted;
  }
  return null;
}

/**
 * Rejects policies that would silently widen the money-handling surface:
 * duplicate mint entries, a missing peg declaration, or a zero freshness window.
 */
export function assertPolicyIsSound(policy: MerchantPolicy): void {
  const seen = new Set<string>();
  for (const accepted of policy.acceptedMints) {
    const key = mintKey(accepted.mint);
    if (seen.has(key)) {
      throw new PolicyError("duplicate_mint", `duplicate accepted mint ${key}`);
    }
    seen.add(key);
    if (accepted.method === "market_price" && !accepted.priceAssetId) {
      throw new PolicyError(
        "missing_price_asset",
        `${accepted.symbol} uses market pricing but declares no priceAssetId`,
      );
    }
    if (accepted.mint.kind === "spl" && accepted.mint.decimals < 0) {
      throw new PolicyError("invalid_decimals", `${accepted.symbol} has negative decimals`);
    }
  }
  if (policy.priceMaxSkewSeconds <= 0) {
    throw new PolicyError("invalid_skew", "priceMaxSkewSeconds must be positive");
  }
  if (policy.defaultSettlementToleranceCents < 0n) {
    throw new PolicyError("invalid_tolerance", "settlement tolerance cannot be negative");
  }
  if (policy.defaultSettlementToleranceCents > MAX_SETTLEMENT_TOLERANCE_CENTS) {
    throw new PolicyError(
      "tolerance_too_large",
      `settlement tolerance ${policy.defaultSettlementToleranceCents} exceeds the ${MAX_SETTLEMENT_TOLERANCE_CENTS} cent ceiling`,
    );
  }
  if (policy.autoApplyUnreferenced !== false) {
    throw new PolicyError(
      "unsafe_auto_apply",
      "unreferenced auto-allocation is not permitted by LedgerHound policy",
    );
  }
}

/** Confidence gating: does this confirmation status permit a state change? */
export function confirmationIsSufficient(
  status: string,
  minimum: MerchantPolicy["minimumConfirmation"],
): boolean {
  const rank: Record<string, number> = { processed: 0, confirmed: 1, finalized: 2 };
  const have = rank[status];
  const need = rank[minimum];
  if (have === undefined || need === undefined) return false;
  return have >= need;
}
