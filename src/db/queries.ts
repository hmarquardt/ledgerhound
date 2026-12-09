/** Read paths. Workers read from the primary database; no read replica is used. */

import type { D1Like } from "./d1.ts";
import { all, first } from "./d1.ts";
import type {
  ChainTransactionRow,
  CustomerRow,
  ExceptionRow,
  InvoiceRow,
  JournalRow,
  MerchantRow,
  PaymentRow,
  PaymentView,
} from "./rows.ts";

export function getMerchant(db: D1Like): Promise<MerchantRow | null> {
  return first<MerchantRow>(db, `SELECT * FROM merchants ORDER BY created_at LIMIT 1`);
}

export function listCustomers(db: D1Like, merchantId: string): Promise<CustomerRow[]> {
  return all<CustomerRow>(db, `SELECT * FROM customers WHERE merchant_id = ? ORDER BY created_at`, merchantId);
}

export function listInvoices(db: D1Like, merchantId: string, limit = 100): Promise<InvoiceRow[]> {
  return all<InvoiceRow>(
    db,
    `SELECT * FROM invoices WHERE merchant_id = ? ORDER BY issued_at DESC LIMIT ?`,
    merchantId,
    limit,
  );
}

export function getInvoice(db: D1Like, invoiceId: string): Promise<InvoiceRow | null> {
  return first<InvoiceRow>(db, `SELECT * FROM invoices WHERE id = ?`, invoiceId);
}

export function getInvoiceByReference(db: D1Like, reference: string): Promise<InvoiceRow | null> {
  return first<InvoiceRow>(db, `SELECT * FROM invoices WHERE reference = ?`, reference);
}

export function listOpenInvoices(db: D1Like, merchantId: string): Promise<InvoiceRow[]> {
  return all<InvoiceRow>(
    db,
    `SELECT * FROM invoices WHERE merchant_id = ? AND status IN ('open','partially_paid') ORDER BY due_at, issued_at`,
    merchantId,
  );
}

const PAYMENT_VIEW = `
  SELECT p.*,
         a.amount_cents AS allocated_cents,
         a.invoice_id AS invoice_id,
         i.invoice_number AS invoice_number,
         CASE WHEN p.value_cents IS NULL THEN NULL ELSE p.value_cents - COALESCE(a.amount_cents, 0) END AS excess_cents
    FROM payments p
    LEFT JOIN allocations a ON a.payment_id = p.id
    LEFT JOIN invoices i ON i.id = a.invoice_id`;

export function listPayments(db: D1Like, merchantId: string, limit = 100): Promise<PaymentView[]> {
  return all<PaymentView>(
    db,
    `${PAYMENT_VIEW} WHERE p.merchant_id = ? ORDER BY p.block_time DESC, p.slot DESC LIMIT ?`,
    merchantId,
    limit,
  );
}

export function getPayment(db: D1Like, paymentId: string): Promise<PaymentView | null> {
  return first<PaymentView>(db, `${PAYMENT_VIEW} WHERE p.id = ?`, paymentId);
}

export function findPaymentBySignature(db: D1Like, signature: string): Promise<PaymentView | null> {
  return first<PaymentView>(db, `${PAYMENT_VIEW} WHERE p.signature = ? ORDER BY p.transfer_index LIMIT 1`, signature);
}

export function listExceptions(db: D1Like, merchantId: string, status = "open"): Promise<ExceptionRow[]> {
  return all<ExceptionRow>(
    db,
    `SELECT * FROM exceptions WHERE merchant_id = ? AND status = ? ORDER BY opened_at DESC`,
    merchantId,
    status,
  );
}

/** Open and resolved exceptions together, so an audit or public demo can inspect resolutions too. */
export function listAllExceptions(db: D1Like, merchantId: string, limit = 100): Promise<ExceptionRow[]> {
  return all<ExceptionRow>(
    db,
    `SELECT * FROM exceptions WHERE merchant_id = ?
      ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, opened_at DESC LIMIT ?`,
    merchantId,
    limit,
  );
}

export function getException(db: D1Like, exceptionId: string): Promise<ExceptionRow | null> {
  return first<ExceptionRow>(db, `SELECT * FROM exceptions WHERE id = ?`, exceptionId);
}

export function countOpenExceptions(db: D1Like, merchantId: string): Promise<number> {
  return first<{ c: number }>(
    db,
    `SELECT COUNT(*) AS c FROM exceptions WHERE merchant_id = ? AND status = 'open'`,
    merchantId,
  ).then((row) => row?.c ?? 0);
}

export function listValuations(db: D1Like, paymentId: string): Promise<Record<string, unknown>[]> {
  return all(db, `SELECT * FROM valuations WHERE payment_id = ? ORDER BY attempt`, paymentId);
}

export function getEvidence(db: D1Like, evidenceId: string): Promise<{
  id: string;
  payload_json: string;
  payload_sha256: string;
  captured_at: string;
  source: string;
  rpc_endpoint: string | null;
} | null> {
  return first(db, `SELECT id, payload_json, payload_sha256, captured_at, source, rpc_endpoint FROM payment_evidence WHERE id = ?`, evidenceId);
}

export function listJournal(db: D1Like, merchantId: string, limit = 200): Promise<JournalRow[]> {
  return all<JournalRow>(
    db,
    `SELECT * FROM journal WHERE merchant_id = ? ORDER BY seq DESC LIMIT ?`,
    merchantId,
    limit,
  );
}

export function getCursor(
  db: D1Like,
  network: string,
  address: string,
  cursorType: string,
): Promise<{ last_signature: string | null; last_slot: number | null } | null> {
  return first(
    db,
    `SELECT last_signature, last_slot FROM cursors WHERE network = ? AND address = ? AND cursor_type = ?`,
    network,
    address,
    cursorType,
  );
}

/** Chain transactions still needing a fetch, oldest first so cursors can progress. */
export function listChainToFetch(
  db: D1Like,
  network: string,
  limit: number,
  maxAttempts: number,
): Promise<ChainTransactionRow[]> {
  return all<ChainTransactionRow>(
    db,
    `SELECT * FROM chain_transactions
      WHERE network = ? AND state IN ('discovered','unavailable') AND attempts < ?
      ORDER BY slot ASC, signature ASC LIMIT ?`,
    network,
    maxAttempts,
    limit,
  );
}

/** True when every discovered transaction for an address is in a terminal state. */
export async function isAddressQuiescent(db: D1Like, network: string, address: string): Promise<boolean> {
  const row = await first<{ c: number }>(
    db,
    `SELECT COUNT(*) AS c FROM chain_transactions
      WHERE network = ? AND address = ? AND state IN ('discovered','unavailable')`,
    network,
    address,
  );
  return (row?.c ?? 0) === 0;
}

export function listPaymentsNeedingValuation(
  db: D1Like,
  merchantId: string,
  limit: number,
): Promise<PaymentRow[]> {
  return all<PaymentRow>(
    db,
    // Only retryable reasons are retried. A rejected mint or a missing block time
    // cannot be fixed by asking the market again, so those payments stop consuming
    // budget and stay in the exception queue until a human changes policy.
    `SELECT * FROM payments WHERE merchant_id = ? AND value_cents IS NULL
        AND state IN ('observed','blocked','excepted')
        AND valuation_attempts < 6
        AND (valuation_reason IS NULL
             OR valuation_reason IN ('price_unavailable','price_stale','unconfirmed'))
      ORDER BY block_time ASC LIMIT ?`,
    merchantId,
    limit,
  );
}

export function listPaymentsNeedingReconciliation(
  db: D1Like,
  merchantId: string,
  limit: number,
): Promise<PaymentRow[]> {
  return all<PaymentRow>(
    db,
    // 'blocked' payments are included so a terminal valuation failure (unsupported
    // mint, missing block time) still reaches the engine and therefore the exception
    // queue. Without this, a rejected asset would be invisible to the merchant.
    `SELECT * FROM payments WHERE merchant_id = ? AND state IN ('valued','blocked')
      ORDER BY block_time ASC, slot ASC LIMIT ?`,
    merchantId,
    limit,
  );
}

export function listAllocationForPayment(
  db: D1Like,
  paymentId: string,
): Promise<{ invoice_id: string; amount_cents: number } | null> {
  return first(db, `SELECT invoice_id, amount_cents FROM allocations WHERE payment_id = ?`, paymentId);
}

/**
 * Conservation roll-up.
 *
 * `excess` is defined as valued minus allocated, so it can never drift: it is the
 * money that arrived but was not applied to an invoice. It is now split into two
 * separately reported quantities, because they mean different things to a merchant:
 *
 *   unallocatedCents  — valued, applied to nothing (unidentified / rejected / blocked)
 *   overpaymentCents  — allocated to an invoice, with a surplus beyond what it needed
 *
 * Both must add up to `excessCents`, and the invariant check asserts that.
 */
export async function conservation(db: D1Like, merchantId: string): Promise<{
  payments: number;
  valuedCents: number;
  allocatedCents: number;
  excessCents: number;
  unallocatedCents: number;
  overpaymentCents: number;
  invoicedCents: number;
  paidCents: number;
  overAllocatedInvoices: number;
  conservationOk: boolean;
}> {
  const payments = await first<{ c: number }>(db, `SELECT COUNT(*) AS c FROM payments WHERE merchant_id = ?`, merchantId);
  const valued = await first<{ v: number | null }>(
    db,
    `SELECT COALESCE(SUM(value_cents),0) AS v FROM payments WHERE merchant_id = ? AND value_cents IS NOT NULL`,
    merchantId,
  );
  const allocated = await first<{ a: number | null }>(
    db,
    `SELECT COALESCE(SUM(a.amount_cents),0) AS a FROM allocations a JOIN invoices i ON i.id = a.invoice_id WHERE i.merchant_id = ?`,
    merchantId,
  );
  const parked = await first<{ c: number | null }>(
    db,
    `SELECT COALESCE(SUM(p.value_cents),0) AS c FROM payments p
       WHERE p.merchant_id = ? AND p.value_cents IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM allocations a WHERE a.payment_id = p.id)`,
    merchantId,
  );
  // Money that was allocated to an invoice and still exceeded it. Distinct from a
  // receipt that was never allocated at all.
  const surplus = await first<{ c: number | null }>(
    db,
    `SELECT COALESCE(SUM(p.value_cents - a.amount_cents),0) AS c FROM payments p
        JOIN allocations a ON a.payment_id = p.id
       WHERE p.merchant_id = ? AND p.value_cents IS NOT NULL AND p.value_cents > a.amount_cents`,
    merchantId,
  );
  const invoiceTotals = await first<{ invoiced: number | null; paid: number | null }>(
    db,
    `SELECT COALESCE(SUM(amount_due_cents),0) AS invoiced, COALESCE(SUM(paid_cents),0) AS paid FROM invoices WHERE merchant_id = ?`,
    merchantId,
  );
  const overAllocated = await first<{ c: number }>(
    db,
    `SELECT COUNT(*) AS c FROM invoices
      WHERE merchant_id = ? AND paid_cents > amount_due_cents`,
    merchantId,
  );

  const valuedCents = valued?.v ?? 0;
  const allocatedCents = allocated?.a ?? 0;
  const excessCents = valuedCents - allocatedCents;
  const unallocatedCents = parked?.c ?? 0;
  const overpaymentCents = surplus?.c ?? 0;
  const overAllocatedInvoices = overAllocated?.c ?? 0;

  return {
    payments: payments?.c ?? 0,
    valuedCents,
    allocatedCents,
    excessCents,
    unallocatedCents,
    overpaymentCents,
    invoicedCents: invoiceTotals?.invoiced ?? 0,
    paidCents: invoiceTotals?.paid ?? 0,
    overAllocatedInvoices,
    // Conservation holds only when the two excess components explain the whole gap.
    conservationOk:
      allocatedCents + excessCents === valuedCents &&
      unallocatedCents + overpaymentCents === excessCents &&
      overAllocatedInvoices === 0,
  };
}
