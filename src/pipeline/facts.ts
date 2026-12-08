/** Conversions between persisted rows and the deterministic core's types. */

import type { InvoiceRecord, MintRef, TransferFact, Valuation } from "../core/types.ts";
import type { InvoiceRow, PaymentRow } from "../db/rows.ts";
import { toInvoiceRecord } from "../db/store.ts";

export const NATIVE_MINT_KEY = "native:SOL";

export function mintFromKey(key: string, decimals: number): MintRef {
  if (key === NATIVE_MINT_KEY) return { kind: "native", symbol: "SOL", decimals: 9 };
  const address = key.startsWith("spl:") ? key.slice(4) : key;
  return { kind: "spl", address, decimals, symbol: null };
}

/** Rebuilds the engine's view of a payment from its stored row. */
export function paymentToFact(row: PaymentRow): TransferFact {
  return {
    ingestKey: row.ingest_key,
    transferIndex: row.transfer_index,
    network: row.network as "devnet" | "mainnet-beta",
    signature: row.signature,
    slot: row.slot,
    blockTime: row.block_time,
    confirmationStatus: row.confirmation_status as TransferFact["confirmationStatus"],
    feePayer: row.fee_payer,
    fromAccount: row.from_account ?? "",
    fromOwner: row.from_owner,
    toAccount: row.to_account ?? "",
    toOwner: row.to_owner ?? "",
    mint: mintFromKey(row.mint, row.mint_decimals),
    amountMinor: BigInt(row.amount_minor),
    decimals: row.mint_decimals,
    referenceCandidates: JSON.parse(row.references_json) as string[],
    memo: row.memo,
    evidence: {
      instructionIndex: row.transfer_index,
      instructionType: "persisted",
      program: "persisted",
      tokenAccountIndex: null,
    },
  };
}

export function invoiceToRecord(row: InvoiceRow): InvoiceRecord {
  return toInvoiceRecord(row);
}

/** Rebuilds a valuation from the payments row plus the latest valuation attempt. */
export function valuationFromRow(
  row: PaymentRow,
  attempt: {
    status: string;
    reason_code: string | null;
    value_cents: number | null;
    value_usd_micros: string | null;
    source: string | null;
    endpoint: string | null;
    price_usd_micros: string | null;
    price_as_of_unix: number | null;
    retrieved_at_unix: number | null;
    skew_seconds: number | null;
    detail: string | null;
  } | null,
): Valuation {
  if (row.value_cents === null || !attempt) {
    return {
      status: "unpriced",
      valueUsdMicros: null,
      valueCents: null,
      price: null,
      reasonCode: (row.valuation_reason as Valuation["reasonCode"]) ?? "price_unavailable",
      detail: "no successful valuation recorded",
    };
  }
  const price =
    attempt.price_usd_micros === null || attempt.price_as_of_unix === null
      ? null
      : {
          source: (attempt.source ?? "coingecko") as Valuation["price"] extends null ? never : "coingecko" | "issuer_peg",
          sourceRef: attempt.endpoint ?? "",
          priceUsdMicros: BigInt(attempt.price_usd_micros),
          asOfUnix: attempt.price_as_of_unix,
          retrievedAtUnix: attempt.retrieved_at_unix ?? 0,
          skewSeconds: attempt.skew_seconds ?? 0,
        };
  return {
    status: "valued",
    valueUsdMicros: BigInt(row.value_cents) * 10_000n,
    valueCents: BigInt(row.value_cents),
    price,
    reasonCode: "price_ok",
    detail: attempt.detail ?? "valued",
  };
}
