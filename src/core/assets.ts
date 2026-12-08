/**
 * Asset labelling.
 *
 * LedgerHound's demo runs on Devnet with a self-issued 6-decimal token. A symbol is
 * never evidence: anyone can create an SPL mint called "USDC". Identity is the mint
 * address, and the only addresses that may be described as genuine USDC are the
 * published Circle mints for the network in question.
 *
 * This module exists so that every surface — tools, findings, pages and exports —
 * gets the same label from one place, and so that "self-issued Devnet token" can
 * never be quietly rendered as USDC.
 */

export interface AssetLabel {
  /** Canonical key used throughout storage: `native:SOL` or `spl:<address>`. */
  readonly key: string;
  readonly displayName: string;
  readonly kind: "native" | "spl";
  /** True only for a published Circle USDC mint on the matching network. */
  readonly isGenuineUsdc: boolean;
  /** True for an SPL mint that is not a recognised stablecoin mint. */
  readonly isSelfIssuedOrUnknown: boolean;
  /** False on Devnet and for every asset that is not genuine USDC. */
  readonly carriesMonetaryValue: boolean;
  readonly note: string;
}

/** Published Circle USDC mints. Identity is the address, never the symbol. */
export const USDC_MINTS: Readonly<Record<"devnet" | "mainnet-beta", readonly string[]>> = {
  devnet: ["4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"],
  "mainnet-beta": [
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    // Wrapped USDC variants are deliberately absent: a wrapped token is not the
    // issuer's obligation and must not be labelled as USDC by this code.
  ],
};

function addressOf(mintKey: string): string {
  return mintKey.startsWith("spl:") ? mintKey.slice(4) : mintKey;
}

export function labelAsset(
  mintKey: string,
  network: "devnet" | "mainnet-beta",
  declaredSymbol?: string | null,
): AssetLabel {
  if (mintKey === "native:SOL" || mintKey === "SOL") {
    return {
      key: "native:SOL",
      displayName: "SOL",
      kind: "native",
      isGenuineUsdc: false,
      isSelfIssuedOrUnknown: false,
      carriesMonetaryValue: network === "mainnet-beta",
      note:
        network === "devnet"
          ? "Devnet SOL has no monetary value. Any price applied to it is a simulated reference valuation."
          : "Native SOL held in the merchant wallet.",
    };
  }
  const address = addressOf(mintKey);
  if (USDC_MINTS[network].includes(address)) {
    return {
      key: `spl:${address}`,
      displayName: "USDC",
      kind: "spl",
      isGenuineUsdc: true,
      isSelfIssuedOrUnknown: false,
      carriesMonetaryValue: network === "mainnet-beta",
      note:
        network === "devnet"
          ? "Genuine Circle Devnet USDC. Test funds: not redeemable, no monetary value."
          : "Genuine Circle USDC.",
    };
  }
  const symbolHint = declaredSymbol ? ` (declared symbol "${declaredSymbol}")` : "";
  return {
    key: `spl:${address}`,
    displayName: `Unverified SPL token ${address.slice(0, 4)}…${address.slice(-4)}${symbolHint}`,
    kind: "spl",
    isGenuineUsdc: false,
    isSelfIssuedOrUnknown: true,
    carriesMonetaryValue: false,
    note:
      "This mint is not a published Circle USDC address. It is a self-issued or unknown token and must not be presented as USDC.",
  };
}

/**
 * The label a page or finding must use. Kept separate from `labelAsset` so callers
 * cannot accidentally print the declared symbol instead.
 */
export function assetDisplayName(mintKey: string, network: "devnet" | "mainnet-beta"): string {
  return labelAsset(mintKey, network).displayName;
}
