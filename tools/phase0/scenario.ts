/**
 * The canonical Phase 0 Devnet scenario.
 *
 * One definition, used by the payment sender, the verifier, the reconciliation
 * proof builder and the tests. If these drift apart the experiment is worthless,
 * so the invoices, references and policy live in exactly one place.
 */

import { createHash } from "node:crypto";
import { base58Encode } from "../../src/core/base58.ts";
import type { MerchantPolicy } from "../../src/core/policy.ts";
import { assertPolicyIsSound } from "../../src/core/policy.ts";
import type { InvoiceRecord, MintRef } from "../../src/core/types.ts";
import { mintKey } from "../../src/core/types.ts";

export const MERCHANT_ID = "merchant-elastic-banana-demo";
export const POLICY_ID = "ledgerhound-devnet-phase0-v1";

/**
 * Solana Pay reference keys are derived deterministically from the invoice
 * number so the scenario is reproducible. A reference is an ordinary 32-byte
 * account key; it does not need to be an on-curve public key.
 */
export function referenceForInvoice(invoiceNumber: string): string {
  const digest = createHash("sha256")
    .update(`ledgerhound:devnet:phase0:${invoiceNumber}`)
    .digest();
  return base58Encode(new Uint8Array(digest));
}

export function nativeSolMint(): MintRef {
  return { kind: "native", symbol: "SOL", decimals: 9 };
}

export function splMint(address: string, decimals: number): MintRef {
  return { kind: "spl", address, decimals, symbol: null };
}

export interface ScenarioAssetSet {
  /** Self-issued 6-decimal test token (NOT USDC). */
  readonly testUsdcMint: string;
  readonly testUsdcDecimals: number;
  /** Deliberately unsupported 9-decimal mint. */
  readonly unsupportedMint: string;
  readonly unsupportedDecimals: number;
}

export function buildInvoices(assets: ScenarioAssetSet): InvoiceRecord[] {
  const usdcKey = mintKey(splMint(assets.testUsdcMint, assets.testUsdcDecimals));
  const solKey = mintKey(nativeSolMint());
  const issuedAt = "2026-12-08T09:00:00.000Z";

  const definitions = [
    {
      id: "inv-1001",
      invoiceNumber: "INV-2026-1001",
      amountDueCents: 125_075n,
      acceptedMints: [usdcKey],
      dueAt: "2026-12-22T00:00:00.000Z",
      memoLabel: "Brand identity sprint",
    },
    {
      id: "inv-1002",
      invoiceNumber: "INV-2026-1002",
      amountDueCents: 500n,
      acceptedMints: [solKey],
      dueAt: "2026-12-15T00:00:00.000Z",
      memoLabel: "Monthly retainer",
    },
    {
      id: "inv-1003",
      invoiceNumber: "INV-2026-1003",
      amountDueCents: 30_000n,
      acceptedMints: [usdcKey],
      dueAt: "2026-12-20T00:00:00.000Z",
      memoLabel: "Packaging artwork",
    },
    {
      id: "inv-1004",
      invoiceNumber: "INV-2026-1004",
      amountDueCents: 29_950n,
      acceptedMints: [usdcKey],
      dueAt: "2026-12-20T00:00:00.000Z",
      memoLabel: "Packaging artwork (alternate quote)",
    },
  ] as const;

  return definitions.map((definition) => ({
    id: definition.id,
    invoiceNumber: definition.invoiceNumber,
    merchantId: MERCHANT_ID,
    currency: "USD" as const,
    amountDueCents: definition.amountDueCents,
    reference: referenceForInvoice(definition.invoiceNumber),
    acceptedMints: definition.acceptedMints,
    status: "open" as const,
    issuedAt,
    dueAt: definition.dueAt,
    memoLabel: definition.memoLabel,
    // Phase 0 intentionally declares zero tolerance so the committed evidence
    // keeps showing the raw 1-cent shortfall. Tolerance is exercised in Phase 1
    // tests and in the demo scenario instead.
    settlementToleranceCents: 0n,
  }));
}

export function buildPolicy(assets: ScenarioAssetSet): MerchantPolicy {
  const policy: MerchantPolicy = {
    policyId: POLICY_ID,
    network: "devnet",
    acceptedMints: [
      {
        mint: splMint(assets.testUsdcMint, assets.testUsdcDecimals),
        symbol: assets.testUsdcMint === CIRCLE_DEVNET_USDC ? "USDC" : "test-USDC",
        // A 6-decimal dollar-denominated test asset is valued at its declared
        // peg. Real Devnet USDC would use the same declared-peg method.
        method: "issuer_peg_usd",
        priceAssetId: null,
      },
      {
        mint: nativeSolMint(),
        symbol: "SOL",
        method: "market_price",
        priceAssetId: "solana",
      },
    ],
    // CoinGecko's 5-minutely granularity near "now" means a 10 minute window is
    // both achievable and honest about the precision of the evidence.
    priceMaxSkewSeconds: 600,
    priceMaxAgeSeconds: 3600,
    minimumConfirmation: "confirmed",
    autoApplyUnreferenced: false,
    unreferencedCandidateWindowCents: 100n,
    defaultSettlementToleranceCents: 0n,
  };
  assertPolicyIsSound(policy);
  return policy;
}

/** Circle-issued Devnet USDC. Present so the same policy can target real USDC. */
export const CIRCLE_DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

/** The Solana Pay label/message a wallet would display. */
export function paymentRequestUrl(
  merchant: string,
  invoice: InvoiceRecord,
  asset: { mint: MintRef | null; amountUi: string },
): string {
  const params = new URLSearchParams();
  params.set("amount", asset.amountUi);
  if (asset.mint && asset.mint.kind === "spl") params.set("spl-token", asset.mint.address);
  params.set("reference", invoice.reference);
  params.set("label", "Elastic Banana");
  params.set("message", `${invoice.invoiceNumber} · ${invoice.memoLabel}`);
  return `solana:${merchant}?${params.toString()}`;
}
