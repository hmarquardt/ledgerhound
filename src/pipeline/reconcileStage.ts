/**
 * Stage 4 — reconciliation.
 *
 * Runs the pure engine over persisted state and writes the outcome atomically.
 * The engine decides; this stage only persists. Policy enforcement, tolerance and
 * reason codes therefore stay in one testable place, and the same code path serves
 * the Worker, the CLI and the tests.
 */

import { reconcile } from "../core/reconcile.ts";
import type { InvoiceRecord, Valuation } from "../core/types.ts";
import { all } from "../db/d1.ts";
import { listInvoices, listPaymentsNeedingReconciliation } from "../db/queries.ts";
import { applyReconciliation } from "../db/store.ts";
import type { InvoiceRow, PaymentRow } from "../db/rows.ts";
import { invoiceToRecord, paymentToFact, valuationFromRow } from "./facts.ts";
import type { PipelineDeps } from "./context.ts";

export interface ReconcileStats {
  attempted: number;
  applied: number;
  exceptions: number;
  duplicates: number;
  errors: string[];
}

const EXCEPTION_KIND: Record<string, string | null> = {
  applied_paid: null,
  applied_partial: null,
  applied_overpaid: "overpayment",
  unidentified_payment: "unidentified_payment",
  rejected_unsupported_mint: "unsupported_mint",
  blocked_unpriced: "blocked_unpriced",
  pending_confirmation: "pending_confirmation",
  duplicate_ignored: null,
};

interface ValuationRow {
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
}

async function latestValuation(deps: PipelineDeps, paymentId: string): Promise<ValuationRow | null> {
  const rows = await all<ValuationRow>(
    deps.db,
    `SELECT status, reason_code, value_cents, value_usd_micros, source, endpoint, price_usd_micros,
            price_as_of_unix, retrieved_at_unix, skew_seconds, detail
       FROM valuations WHERE payment_id = ? ORDER BY attempt DESC LIMIT 1`,
    paymentId,
  );
  return rows[0] ?? null;
}

export async function runReconciliation(
  deps: PipelineDeps,
  limit = 50,
  lease: { holder: string; generation: number } | null = null,
): Promise<ReconcileStats> {
  const stats: ReconcileStats = { attempted: 0, applied: 0, exceptions: 0, duplicates: 0, errors: [] };
  const payments = (await listPaymentsNeedingReconciliation(deps.db, deps.merchant.id, limit)) as PaymentRow[];
  if (payments.length === 0) return stats;

  const invoiceRows = (await listInvoices(deps.db, deps.merchant.id, 500)) as InvoiceRow[];
  const invoices: InvoiceRecord[] = invoiceRows.map(invoiceToRecord);
  const opening = new Map<string, bigint>();
  for (const row of invoiceRows) opening.set(row.id, BigInt(row.paid_cents));

  for (const row of payments) {
    stats.attempted += 1;
    try {
      const fact = paymentToFact(row);
      const valuationRow = await latestValuation(deps, row.id);
      const valuation: Valuation = valuationFromRow(row, valuationRow);

      const run = reconcile({
        runId: `reconcile:${deps.runId}:${row.id}`,
        createdAt: deps.nowIso(),
        policy: deps.policy,
        invoices,
        transfers: [fact],
        valuations: new Map([[fact.ingestKey, valuation]]),
        alreadyIngested: [],
        openingPaidCents: opening,
      });

      const decision = run.decisions[0];
      if (!decision) continue;

      if (decision.outcome === "duplicate_ignored") {
        stats.duplicates += 1;
        continue;
      }

      const exceptionKind = EXCEPTION_KIND[decision.outcome] ?? null;
      const invoiceId = decision.allocation?.invoiceId ?? null;
      // Record which reference produced the match, so the payment page can show the
      // link a human (or the agent) can re-check on chain.
      const matchedInvoice = invoiceId ? invoiceRows.find((row) => row.id === invoiceId) : undefined;
      const matchedReference =
        matchedInvoice && fact.referenceCandidates.includes(matchedInvoice.reference)
          ? matchedInvoice.reference
          : null;

      await applyReconciliation(deps.db, {
        paymentId: row.id,
        merchantId: deps.merchant.id,
        invoiceId,
        amountCents: decision.allocation?.amountCents ?? 0n,
        toleranceAppliedCents: decision.toleranceAppliedCents,
        valueCents: valuation.valueCents ?? 0n,
        reason: decision.allocation?.reason ?? "reference",
        outcome: decision.outcome,
        reasonCodes: decision.reasonCodes,
        candidates: decision.candidateInvoices.map((candidate) => ({
          invoiceNumber: candidate.invoiceNumber,
          outstandingCents: candidate.outstandingCents.toString(),
        })),
        exceptionKind,
        matchedReference,
        lease,
        journalDetail: {
          outcome: decision.outcome,
          reasonCodes: decision.reasonCodes,
          signature: fact.signature,
          transferIndex: fact.transferIndex,
          amountMinor: fact.amountMinor.toString(),
          mint: row.mint,
          valueCents: valuation.valueCents?.toString() ?? null,
          allocatedCents: decision.allocation?.amountCents.toString() ?? null,
          toleranceAppliedCents: decision.toleranceAppliedCents.toString(),
          remainingCents: decision.remainingCents?.toString() ?? null,
          excessCents: decision.excessCents.toString(),
          invoiceNumber: decision.allocation?.invoiceNumber ?? null,
          candidateInvoices: decision.candidateInvoices.map((c) => c.invoiceNumber),
          humanApprovalRequired: decision.humanApprovalRequired,
          policyId: deps.policy.policyId,
        },
        now: deps.nowIso(),
      });

      if (exceptionKind) stats.exceptions += 1;
      else stats.applied += 1;
    } catch (error) {
      stats.errors.push(`${row.ingest_key}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return stats;
}
