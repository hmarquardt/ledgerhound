/**
 * Receipt classification.
 *
 * Phase 1's conservation roll-up collapsed two different things into "excess":
 *   - money that arrived but was never applied to any invoice (an unallocated
 *     receipt — what a merchant must action), and
 *   - money that was applied to an invoice *and then some* (a genuine
 *     overpayment, where the customer paid more than the invoice required).
 *
 * They have different owners, different follow-ups and different journal trails, so
 * they are classified separately here and reported separately everywhere.
 */

export type ReceiptClass =
  /** Valued, allocated, and the invoice is fully settled by this money. */
  | "settled"
  /** Valued and allocated, but the invoice still needs more. */
  | "partial"
  /** Valued and allocated, and the customer paid more than the invoice required. */
  | "overpayment"
  /** Valued, but applied to no invoice at all: it belongs to nothing yet. */
  | "unallocated_receipt"
  /** No valuation exists, so no accounting statement can be made about it. */
  | "unvalued";

export interface ReceiptInput {
  readonly valueCents: bigint | null;
  readonly allocatedCents: bigint | null;
  /** Outstanding balance on the allocated invoice after this credit, if known. */
  readonly invoiceRemainingCents?: bigint | null;
}

export interface ReceiptClassification {
  readonly kind: ReceiptClass;
  /** What the merchant should understand from it, in plain English. */
  readonly description: string;
  /** True when the merchant still has to do something about this money. */
  readonly needsAttention: boolean;
  readonly excessCents: bigint;
}

export function classifyReceipt(input: ReceiptInput): ReceiptClassification {
  const { valueCents, allocatedCents } = input;
  if (valueCents === null) {
    return {
      kind: "unvalued",
      description: "This payment has no market valuation, so nothing can be credited yet.",
      needsAttention: true,
      excessCents: 0n,
    };
  }
  const allocated = allocatedCents ?? 0n;
  const excess = valueCents > allocated ? valueCents - allocated : 0n;

  if (allocated === 0n) {
    return {
      kind: "unallocated_receipt",
      description:
        "Money arrived in the wallet but is not attached to any invoice. Nothing has been credited.",
      needsAttention: true,
      excessCents: valueCents,
    };
  }
  if (excess > 0n) {
    return {
      kind: "overpayment",
      description: "This payment covered its invoice and left a surplus that is not credited to anything.",
      needsAttention: true,
      excessCents: excess,
    };
  }
  const remaining = input.invoiceRemainingCents ?? 0n;
  if (remaining > 0n) {
    return {
      kind: "partial",
      description: "This payment was credited to an invoice that still has a balance.",
      needsAttention: true,
      excessCents: 0n,
    };
  }
  return {
    kind: "settled",
    description: "This payment was credited and the invoice is settled. Nothing outstanding.",
    needsAttention: false,
    excessCents: 0n,
  };
}

export interface ReceiptBreakdown {
  readonly unallocatedReceiptCents: bigint;
  readonly overpaymentCents: bigint;
  /** unallocated + overpayment; equals valued - allocated when inputs are complete. */
  readonly excessCents: bigint;
}

export function receiptBreakdown(receipts: readonly ReceiptInput[]): ReceiptBreakdown {
  let unallocated = 0n;
  let overpayment = 0n;
  for (const receipt of receipts) {
    const classified = classifyReceipt(receipt);
    if (classified.kind === "unallocated_receipt") unallocated += receipt.valueCents ?? 0n;
    if (classified.kind === "overpayment") overpayment += classified.excessCents;
  }
  return {
    unallocatedReceiptCents: unallocated,
    overpaymentCents: overpayment,
    excessCents: unallocated + overpayment,
  };
}
