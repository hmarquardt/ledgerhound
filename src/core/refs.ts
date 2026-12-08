/**
 * Deterministic invoice references for Solana Pay.
 *
 * A reference is an ordinary 32-byte account key that the payer's wallet includes
 * as a read-only account, which is how the merchant can find the payment later.
 * Deriving it from (network, merchant, invoice number) makes it reproducible and
 * collision-resistant without storing a mapping first.
 */

import { base58Encode } from "./base58.ts";

export async function deriveInvoiceReference(input: {
  network: string;
  merchantId: string;
  invoiceNumber: string;
}): Promise<string> {
  const material = `ledgerhound:invoice:${input.network}:${input.merchantId}:${input.invoiceNumber}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  return base58Encode(new Uint8Array(digest));
}
