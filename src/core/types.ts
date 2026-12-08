/**
 * Shared LedgerHound domain types.
 *
 * These types are the contract between the on-chain evidence layer
 * (`src/core/solana.ts`), the valuation layer (`src/core/pricing.ts`) and the
 * deterministic reconciliation engine (`src/core/reconcile.ts`). They are
 * runtime-agnostic: no Node.js and no Cloudflare-specific APIs appear here, so
 * the same code runs in Workers, in local tooling and in tests.
 */

export type Network = "devnet" | "mainnet-beta";

export const NATIVE_MINT_SENTINEL = "native:SOL";

export type MintRef =
  | { readonly kind: "native"; readonly symbol: "SOL"; readonly decimals: 9 }
  | {
      readonly kind: "spl";
      /** Base58 mint address. Identity is the mint address, never the symbol. */
      readonly address: string;
      readonly decimals: number;
      readonly symbol: string | null;
    };

export function mintKey(mint: MintRef): string {
  return mint.kind === "native" ? NATIVE_MINT_SENTINEL : `spl:${mint.address}`;
}

export function mintDecimals(mint: MintRef): number {
  return mint.decimals;
}

/** The four genuine Devnet wallets used by the Phase 0 experiment. */
export type WalletRole = "merchant" | "customer_a" | "customer_b" | "customer_c";

export interface WalletDescriptor {
  readonly role: WalletRole;
  readonly publicKey: string;
}

/** Commitment levels as reported by Solana RPC. */
export type ConfirmationStatus = "processed" | "confirmed" | "finalized";

/**
 * A single normalised value transfer observed on chain.
 *
 * Extraction is deliberately conservative: a `TransferFact` is only emitted for
 * a credit that the RPC's `jsonParsed` encoding makes explicit. Nothing is
 * inferred from raw instruction bytes and no symbol is trusted.
 */
export interface TransferFact {
  /** Deterministic ingestion key: `network:signature:transfer:<index>`. */
  readonly ingestKey: string;
  /**
   * Position of this credit within its transaction. Chain identity of a payment
   * is (network, signature, transferIndex): a transaction may carry several
   * credits to the merchant, and each is a separate receivable event.
   */
  readonly transferIndex: number;
  readonly network: Network;
  readonly signature: string;
  readonly slot: number;
  /** Unix seconds from the block; null when the RPC had no block time. */
  readonly blockTime: number | null;
  readonly confirmationStatus: ConfirmationStatus;
  /** Payer / fee payer that signed the transaction. */
  readonly feePayer: string | null;
  readonly fromAccount: string;
  readonly fromOwner: string | null;
  /** Merchant wallet that received the credit (token account owner resolved). */
  readonly toAccount: string;
  readonly toOwner: string;
  readonly mint: MintRef;
  /** Integer base units. For native SOL this is lamports. */
  readonly amountMinor: bigint;
  readonly decimals: number;
  /** Solana Pay reference keys present as read-only account keys. */
  readonly referenceCandidates: readonly string[];
  /** Memo instruction text if present. Treated strictly as untrusted data. */
  readonly memo: string | null;
  readonly evidence: {
    readonly instructionIndex: number;
    readonly instructionType: string;
    readonly program: string;
    readonly tokenAccountIndex: number | null;
  };
}

// ---------------------------------------------------------------------------
// Invoicing
// ---------------------------------------------------------------------------

export type InvoiceStatus = "draft" | "open" | "partially_paid" | "paid" | "void";

export interface InvoiceRecord {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly merchantId: string;
  readonly currency: "USD";
  /** Amount due in USD cents. */
  readonly amountDueCents: bigint;
  /** Base58 32-byte Solana Pay reference derived per invoice. */
  readonly reference: string;
  /** Mints the merchant accepts for this invoice (by mint key). */
  readonly acceptedMints: readonly string[];
  readonly status: InvoiceStatus;
  readonly issuedAt: string;
  readonly dueAt: string | null;
  readonly memoLabel: string;
  /**
   * Declared shortfall (in USD cents) that is still accepted as full settlement.
   * Captured on the invoice at creation so a later policy change cannot
   * retroactively re-settle or un-settle historical invoices.
   */
  readonly settlementToleranceCents: bigint;
}

// ---------------------------------------------------------------------------
// Valuation
// ---------------------------------------------------------------------------

export type PriceSource =
  /** Issuer-declared dollar peg, e.g. USDC. Not a market observation. */
  | "issuer_peg"
  /** CoinGecko market data. */
  | "coingecko";

export interface PriceEvidence {
  readonly source: PriceSource;
  /** Endpoint or policy identifier that produced the number. */
  readonly sourceRef: string;
  /** Price per whole token, USD micro-units. */
  readonly priceUsdMicros: bigint;
  /** Unix seconds the price is deemed to apply to. */
  readonly asOfUnix: number;
  /** Unix seconds the evidence was retrieved by LedgerHound. */
  readonly retrievedAtUnix: number;
  /** |asOfUnix - transactionBlockTime| in seconds. */
  readonly skewSeconds: number;
  readonly note?: string;
}

export type ValuationStatus = "valued" | "unpriced";

export interface Valuation {
  readonly status: ValuationStatus;
  /** USD micro-units, half-up rounded, remainder disclosed. */
  readonly valueUsdMicros: bigint | null;
  readonly valueCents: bigint | null;
  readonly price: PriceEvidence | null;
  /** Machine-readable reason when `status === "unpriced"`. */
  readonly reasonCode: ReconcileReasonCode | null;
  readonly detail: string | null;
}

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

export type ReconcileReasonCode =
  /** Price evidence exists and is inside the freshness window. */
  | "price_ok"
  /** No price evidence could be retrieved for this asset. */
  | "price_unavailable"
  /** Price evidence exists but is older/newer than the freshness window. */
  | "price_stale"
  /** Price evidence is for a different asset than the transfer mint. */
  | "price_asset_mismatch"
  /** Mint is not in the merchant allow-list. */
  | "unsupported_mint"
  /** Transfer is not yet `confirmed`/`finalized`. */
  | "unconfirmed"
  /** Transaction has no block time, so time-of-payment valuation is impossible. */
  | "missing_block_time"
  /** Reference matched exactly one open invoice. */
  | "reference_match"
  /** No reference on the transfer; candidate invoices were found but not applied. */
  | "reference_missing"
  /** Reference present but matches no invoice for this merchant. */
  | "reference_unknown"
  /** Reference matched an invoice that is already settled. */
  | "reference_already_settled"
  /** Same chain transfer already ingested; nothing changed. */
  | "duplicate_ingest"
  /** Value equals the outstanding balance. */
  | "exact_match"
  /** Value is below the outstanding balance. */
  | "partial_payment"
  /** Value exceeds the outstanding balance. */
  | "overpayment"
  /** Invoice settled by this ingestion. */
  | "settled"
  /** Settled only because the declared tolerance covered the residual shortfall. */
  | "settled_within_tolerance";

export type ReconciliationOutcome =
  /** Applied to an invoice and the invoice is now paid. */
  | "applied_paid"
  /** Applied to an invoice, invoice remains open (partial). */
  | "applied_partial"
  /** Applied with an excess credit; requires human review of the surplus. */
  | "applied_overpaid"
  /** Anchored to the merchant but not applied to any invoice. */
  | "unidentified_payment"
  /** Rejected: asset not accepted by policy. */
  | "rejected_unsupported_mint"
  /** Blocked: valuation could not be established deterministically. */
  | "blocked_unpriced"
  /** Blocked: chain confirmation insufficient. */
  | "pending_confirmation"
  /** No state change: identical transfer already recorded. */
  | "duplicate_ignored";

export interface AllocationRecord {
  readonly invoiceId: string;
  readonly invoiceNumber: string;
  /** USD cents credited to the invoice by this reconciliation. */
  readonly amountCents: bigint;
  readonly reason: "reference" | "policy_candidate";
}

export interface CandidateInvoice {
  readonly invoiceId: string;
  readonly invoiceNumber: string;
  readonly outstandingCents: bigint;
  readonly dueAt: string | null;
}

export interface ReconcileDecision {
  readonly ingestKey: string;
  readonly signature: string;
  readonly outcome: ReconciliationOutcome;
  readonly reasonCodes: readonly ReconcileReasonCode[];
  readonly valuation: Valuation;
  readonly allocation: AllocationRecord | null;
  /** Positive when the merchant received more than the invoice required. */
  readonly excessCents: bigint;
  /** Remaining balance on the matched invoice after this decision. */
  readonly remainingCents: bigint | null;
  /**
   * Shortfall that the invoice's declared tolerance absorbed in order to settle.
   * Always separate from `valuation.valueCents`: the amount received is never
   * rewritten to match the invoice.
   */
  readonly toleranceAppliedCents: bigint;
  readonly candidateInvoices: readonly CandidateInvoice[];
  readonly humanApprovalRequired: boolean;
  readonly policyId: string;
}

export interface InvoiceStateAfterRun {
  readonly invoiceId: string;
  readonly invoiceNumber: string;
  readonly amountDueCents: bigint;
  readonly paidCents: bigint;
  readonly toleranceAppliedCents: bigint;
  readonly status: InvoiceStatus;
}

export interface ReconciliationRun {
  readonly runId: string;
  readonly network: Network;
  readonly createdAt: string;
  readonly policyId: string;
  readonly decisions: readonly ReconcileDecision[];
  readonly invoiceStates: readonly InvoiceStateAfterRun[];
}

