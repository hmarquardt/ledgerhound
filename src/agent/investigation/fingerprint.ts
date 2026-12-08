/**
 * Content fingerprint for an exception.
 *
 * Purpose: never spend inference twice on identical inputs. The fingerprint covers
 * everything an investigation's conclusion depends on — the exception, the payment's
 * valuation, and the state of the open invoices it could be matched against — so:
 *
 *   - an unchanged exception maps to the same fingerprint and is not re-investigated;
 *   - any material change (a revaluation, another payment settling a candidate
 *     invoice) produces a new fingerprint and therefore a new investigation.
 *
 * It is a hash of data only: no timestamps, no random ids, no ordering assumptions.
 */

export interface FingerprintInput {
  readonly exceptionId: string;
  readonly kind: string;
  readonly reasonCodes: readonly string[];
  readonly paymentId: string;
  readonly paymentValueCents: number | null;
  readonly paymentState: string;
  readonly referenceMatched: string | null;
  /** Open invoice candidates, as `number:outstandingCents:status`. */
  readonly invoiceCandidates: readonly string[];
}

export async function fingerprintException(input: FingerprintInput): Promise<string> {
  const canonical = JSON.stringify({
    v: 1,
    exceptionId: input.exceptionId,
    kind: input.kind,
    reasonCodes: [...input.reasonCodes].sort(),
    paymentId: input.paymentId,
    valueCents: input.paymentValueCents,
    paymentState: input.paymentState,
    referenceMatched: input.referenceMatched,
    invoices: [...input.invoiceCandidates].sort(),
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}
