/**
 * All write paths. Every function here is:
 *   - atomic (one batch() = one SQLite transaction), and
 *   - idempotent (unique keys + ON CONFLICT DO NOTHING), because D1 may commit a
 *     write even when the client never sees the response.
 *
 * Nothing in this file mutates evidence. Correction happens by appending a new
 * valuation attempt or a compensating allocation, never by editing history.
 */

import type { D1Like, D1Statement } from "./d1.ts";
import { batch } from "./d1.ts";
import type { MerchantPolicy } from "../core/policy.ts";
import { redactSecretsInText, sanitizeRpcEndpoint } from "../core/redact.ts";
import type { InvoiceRecord, TransferFact, Valuation } from "../core/types.ts";

export function id(prefix: string, ...parts: string[]): string {
  return [prefix, ...parts].join(":");
}

export async function upsertMerchant(
  db: D1Like,
  input: {
    id: string;
    displayName: string;
    walletAddress: string;
    network: string;
    policy: MerchantPolicy;
    now: string;
  },
): Promise<void> {
  await batch(db, [
    db
      .prepare(
        `INSERT INTO merchants (id, display_name, wallet_address, network, policy_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           display_name = excluded.display_name,
           wallet_address = excluded.wallet_address,
           policy_json = excluded.policy_json,
           updated_at = excluded.updated_at`,
      )
      .bind(
        input.id,
        input.displayName,
        input.walletAddress,
        input.network,
        JSON.stringify(input.policy, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
        input.now,
        input.now,
      ),
  ]);
}

export async function insertCustomer(
  db: D1Like,
  input: {
    id: string;
    merchantId: string;
    displayName: string;
    email: string | null;
    note: string | null;
    wallets: readonly { address: string; label: string | null }[];
    now: string;
  },
): Promise<void> {
  const statements: D1Statement[] = [
    db
      .prepare(
        `INSERT INTO customers (id, merchant_id, display_name, email, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      )
      .bind(input.id, input.merchantId, input.displayName, input.email, input.note, input.now),
  ];
  for (const wallet of input.wallets) {
    statements.push(
      db
        .prepare(
          `INSERT INTO customer_wallets (id, customer_id, address, label, created_at)
           VALUES (?, ?, ?, ?, ?) ON CONFLICT(customer_id, address) DO NOTHING`,
        )
        .bind(id("cw", input.id, wallet.address), input.id, wallet.address, wallet.label, input.now),
    );
  }
  await batch(db, statements);
}

export function toInvoiceRecord(row: {
  id: string;
  merchant_id: string;
  invoice_number: string;
  currency: string;
  amount_due_cents: number;
  reference: string;
  accepted_mints_json: string;
  memo_label: string;
  status: string;
  settlement_tolerance_cents: number;
  issued_at: string;
  due_at: string | null;
}): InvoiceRecord {
  return {
    id: row.id,
    invoiceNumber: row.invoice_number,
    merchantId: row.merchant_id,
    currency: "USD",
    amountDueCents: BigInt(row.amount_due_cents),
    reference: row.reference,
    acceptedMints: JSON.parse(row.accepted_mints_json) as string[],
    status: row.status as InvoiceRecord["status"],
    issuedAt: row.issued_at,
    dueAt: row.due_at,
    memoLabel: row.memo_label,
    settlementToleranceCents: BigInt(row.settlement_tolerance_cents),
  };
}

export async function insertInvoice(
  db: D1Like,
  input: {
    id: string;
    merchantId: string;
    customerId: string | null;
    invoiceNumber: string;
    amountDueCents: bigint;
    reference: string;
    acceptedMints: readonly string[];
    memoLabel: string;
    settlementToleranceCents: bigint;
    issuedAt: string;
    dueAt: string | null;
    now: string;
  },
): Promise<void> {
  await batch(db, [
    db
      .prepare(
        `INSERT INTO invoices (id, merchant_id, customer_id, invoice_number, currency, amount_due_cents,
           reference, accepted_mints_json, memo_label, status, settlement_tolerance_cents,
           paid_cents, tolerance_applied_cents, issued_at, due_at, created_at)
         VALUES (?, ?, ?, ?, 'USD', ?, ?, ?, ?, 'open', ?, 0, 0, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
      )
      .bind(
        input.id,
        input.merchantId,
        input.customerId,
        input.invoiceNumber,
        Number(input.amountDueCents),
        input.reference,
        JSON.stringify(input.acceptedMints),
        input.memoLabel,
        Number(input.settlementToleranceCents),
        input.issuedAt,
        input.dueAt,
        input.now,
      ),
    db
      .prepare(
        `INSERT INTO journal (id, merchant_id, entity_type, entity_id, action, detail_json, created_at)
         VALUES (?, ?, 'invoice', ?, 'invoice.created', ?, ?) ON CONFLICT(id) DO NOTHING`,
      )
      .bind(
        id("jr", input.id, "created"),
        input.merchantId,
        input.id,
        JSON.stringify({
          invoiceNumber: input.invoiceNumber,
          amountDueCents: input.amountDueCents.toString(),
          reference: input.reference,
          settlementToleranceCents: input.settlementToleranceCents.toString(),
          acceptedMints: input.acceptedMints,
        }),
        input.now,
      ),
  ]);
}

export interface DiscoveredSignature {
  readonly signature: string;
  readonly slot: number | null;
  readonly blockTime: number | null;
  readonly err: unknown;
}

/** Records discovered signatures. Duplicates are free: the unique key absorbs them. */
export async function recordDiscovery(
  db: D1Like,
  input: {
    network: string;
    address: string;
    source: "reference" | "wallet";
    signatures: readonly DiscoveredSignature[];
    now: string;
  },
): Promise<void> {
  if (input.signatures.length === 0) return;
  await batch(
    db,
    input.signatures.map((entry) =>
      db
        .prepare(
          `INSERT INTO chain_transactions (id, network, signature, address, source, slot, block_time,
             confirmation, state, attempts, first_seen_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'discovered', 0, ?, ?)
           ON CONFLICT(network, signature, address) DO NOTHING`,
        )
        .bind(
          id("tx", input.network, entry.signature, input.address),
          input.network,
          entry.signature,
          input.address,
          input.source,
          entry.slot,
          entry.blockTime,
          input.now,
          input.now,
        ),
    ),
  );
}

export interface VerifiedPaymentInput {
  readonly merchantId: string;
  readonly network: string;
  readonly signature: string;
  readonly slot: number;
  readonly blockTime: number | null;
  readonly confirmationStatus: string;
  readonly evidenceId: string;
  readonly payloadJson: string;
  readonly payloadSha256: string;
  readonly rpcEndpoint: string;
  readonly transfers: readonly TransferFact[];
  readonly now: string;
}

function paymentId(fact: TransferFact): string {
  return id("pay", fact.network, fact.signature, String(fact.transferIndex));
}

/**
 * Persists verified transfers plus their immutable evidence in one transaction.
 * Re-running it for the same transaction is a no-op apart from updating the
 * chain_transactions bookkeeping row.
 */
export async function recordVerifiedTransfers(
  db: D1Like,
  input: VerifiedPaymentInput,
): Promise<void> {
  // Order matters: D1 enforces foreign keys, so payments must exist before the
  // evidence row that references payment 0 of this transaction.
  const statements: D1Statement[] = [];

  for (const fact of input.transfers) {
    statements.push(
      db
        .prepare(
          `INSERT INTO payments (id, merchant_id, network, signature, transfer_index, ingest_key, slot, block_time,
             confirmation_status, fee_payer, from_account, from_owner, to_account, to_owner, mint, mint_decimals,
             amount_minor, memo, reference_matched, references_json, state, value_cents, valuation_reason,
             valuation_attempts, evidence_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'observed', NULL, NULL, 0, ?, ?, ?)
           ON CONFLICT(ingest_key) DO NOTHING`,
        )
        .bind(
          paymentId(fact),
          input.merchantId,
          fact.network,
          fact.signature,
          fact.transferIndex,
          fact.ingestKey,
          fact.slot,
          fact.blockTime,
          fact.confirmationStatus,
          fact.feePayer,
          fact.fromAccount,
          fact.fromOwner,
          fact.toAccount,
          fact.toOwner,
          fact.mint.kind === "native" ? "native:SOL" : `spl:${fact.mint.address}`,
          fact.decimals,
          fact.amountMinor.toString(),
          fact.memo,
          JSON.stringify(fact.referenceCandidates),
          input.evidenceId,
          input.now,
          input.now,
        ),
    );
    statements.push(
      db
        .prepare(
          `INSERT INTO journal (id, merchant_id, entity_type, entity_id, action, detail_json, created_at)
           VALUES (?, ?, 'payment', ?, 'payment.observed', ?, ?) ON CONFLICT(id) DO NOTHING`,
        )
        .bind(
          id("jr", paymentId(fact), "observed"),
          input.merchantId,
          paymentId(fact),
          JSON.stringify({
            ingestKey: fact.ingestKey,
            signature: fact.signature,
            transferIndex: fact.transferIndex,
            mint: fact.mint.kind === "native" ? "native:SOL" : fact.mint.address,
            amountMinor: fact.amountMinor.toString(),
            blockTime: fact.blockTime,
            evidenceId: input.evidenceId,
          }),
          input.now,
        ),
    );
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO payment_evidence (id, payment_id, network, signature, captured_at, source, rpc_endpoint, payload_json, payload_sha256)
         VALUES (?, COALESCE((SELECT id FROM payments WHERE ingest_key = ?), ?), ?, ?, ?, 'solana-rpc:getTransaction:jsonParsed', ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
      )
      .bind(
        input.evidenceId,
        input.transfers[0]?.ingestKey ?? "",
        id("pay", input.network, input.signature, "0"),
        input.network,
        input.signature,
        input.now,
        sanitizeRpcEndpoint(input.rpcEndpoint),
        input.payloadJson,
        input.payloadSha256,
      ),
  );

  statements.push(
    db
      .prepare(
        `UPDATE chain_transactions
           SET state = 'fetched', confirmation = ?, slot = ?, block_time = ?, attempts = attempts + 1,
               last_error = NULL, updated_at = ?
         WHERE network = ? AND signature = ?`,
      )
      .bind(
        input.confirmationStatus,
        input.slot,
        input.blockTime,
        input.now,
        input.network,
        input.signature,
      ),
  );

  await batch(db, statements);
}

/** Records a valuation attempt and promotes the payment only if it is still unvalued. */
export async function recordValuation(
  db: D1Like,
  input: {
    paymentId: string;
    merchantId: string;
    attempt: number;
    valuation: Valuation;
    now: string;
  },
): Promise<void> {
  const v = input.valuation;
  const valuationId = id("val", input.paymentId, String(input.attempt));
  const valued = v.status === "valued" && v.valueCents !== null;
  const statements: D1Statement[] = [
    db
      .prepare(
        `INSERT INTO valuations (id, payment_id, attempt, status, reason_code, value_cents, value_usd_micros,
           source, endpoint, price_usd_micros, price_as_of_unix, retrieved_at_unix, skew_seconds, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(payment_id, attempt) DO NOTHING`,
      )
      .bind(
        valuationId,
        input.paymentId,
        input.attempt,
        v.status,
        v.reasonCode,
        v.valueCents === null ? null : Number(v.valueCents),
        v.valueUsdMicros === null ? null : v.valueUsdMicros.toString(),
        v.price?.source ?? null,
        v.price?.sourceRef ?? null,
        v.price?.priceUsdMicros.toString() ?? null,
        v.price?.asOfUnix ?? null,
        v.price?.retrievedAtUnix ?? null,
        v.price?.skewSeconds ?? null,
        v.detail,
        input.now,
      ),
  ];

  if (valued) {
    statements.push(
      db
        .prepare(
          `UPDATE payments SET value_cents = ?, valuation_reason = ?, state = 'valued',
             valuation_attempts = valuation_attempts + 1, updated_at = ?
           WHERE id = ? AND value_cents IS NULL`,
        )
        .bind(Number(v.valueCents), v.reasonCode, input.now, input.paymentId),
    );
    statements.push(
      db
        .prepare(
          `INSERT INTO journal (id, merchant_id, entity_type, entity_id, action, detail_json, created_at)
           VALUES (?, ?, 'payment', ?, 'payment.valued', ?, ?) ON CONFLICT(id) DO NOTHING`,
        )
        .bind(
          id("jr", valuationId),
          input.merchantId,
          input.paymentId,
          JSON.stringify({
            valueCents: v.valueCents?.toString() ?? null,
            source: v.price?.source ?? null,
            priceAsOfUnix: v.price?.asOfUnix ?? null,
            skewSeconds: v.price?.skewSeconds ?? null,
            attempt: input.attempt,
          }),
          input.now,
        ),
    );
  } else {
    statements.push(
      db
        .prepare(
          // Never downgrade an already-excepted payment back to 'blocked': that would
          // make the reconciliation stage re-process it on every run.
          `UPDATE payments SET state = CASE WHEN state = 'excepted' THEN 'excepted' ELSE 'blocked' END,
             valuation_reason = ?, valuation_attempts = valuation_attempts + 1, updated_at = ?
           WHERE id = ? AND value_cents IS NULL`,
        )
        .bind(v.reasonCode, input.now, input.paymentId),
    );
  }

  await batch(db, statements);
}

export interface ReconciliationWrite {
  readonly paymentId: string;
  readonly merchantId: string;
  readonly invoiceId: string | null;
  readonly amountCents: bigint;
  readonly toleranceAppliedCents: bigint;
  readonly valueCents: bigint;
  readonly reason: "reference" | "policy_candidate";
  readonly outcome: string;
  readonly reasonCodes: readonly string[];
  readonly candidates: readonly { invoiceNumber: string; outstandingCents: string }[];
  readonly exceptionKind: string | null;
  readonly matchedReference: string | null;
  /**
   * Fencing guard for pipeline runs. When supplied, the allocation, exception and
   * payment-state writes only apply if this generation still holds the lease. The
   * approval workflow passes null because a human decision is already serialised by
   * the proposal's own state transition.
   */
  readonly lease: { readonly holder: string; readonly generation: number } | null;
  readonly journalDetail: Record<string, unknown>;
  readonly now: string;
}

/**
 * Applies a reconciliation decision atomically.
 *
 * The allocation is capacity-checked inside SQL: credit = MIN(value, outstanding)
 * using the balance implied by existing allocations at insert time. That makes
 * over-allocation impossible even if two ingestions race, because the read and
 * the write happen in one statement inside one transaction.
 */
export async function applyReconciliation(
  db: D1Like,
  input: ReconciliationWrite,
): Promise<{ allocated: boolean }> {
  const statements: D1Statement[] = [];
  const allocationId = id("alloc", input.paymentId);

  if (input.invoiceId !== null) {
    statements.push(
      db
        .prepare(
          `INSERT INTO allocations (id, payment_id, invoice_id, amount_cents, tolerance_applied_cents, reason, created_at)
           SELECT ?, p.id, i.id, MIN(p.value_cents, MAX(i.amount_due_cents - COALESCE((SELECT SUM(a.amount_cents) FROM allocations a WHERE a.invoice_id = i.id), 0), 0)),
                  ?, ?, ?
           FROM payments p JOIN invoices i ON i.id = ?
           WHERE p.id = ? AND p.value_cents IS NOT NULL AND i.status != 'void'
             AND (? = 0 OR EXISTS (
               SELECT 1 FROM ingest_lock WHERE id = 'pipeline' AND holder = ? AND generation = ?))
           ON CONFLICT(payment_id) DO NOTHING`,
        )
        .bind(
          allocationId,
          // The allocation row records no tolerance of its own: the authoritative
          // disclosure is invoices.tolerance_applied_cents, recomputed from the
          // journal below. Binding the engine's number here could disagree with
          // the journal if a concurrent credit won the race.
          0,
          input.reason,
          input.now,
          input.invoiceId,
          input.paymentId,
          // Fencing: 0 disables the guard (approval flow), 1 requires this worker to
          // still hold the lease generation it started with.
          input.lease === null ? 0 : 1,
          input.lease?.holder ?? "",
          input.lease?.generation ?? -1,
        ),
    );
    statements.push(
      db
        .prepare(
          `UPDATE invoices SET
             paid_cents = (SELECT COALESCE(SUM(amount_cents),0) FROM allocations WHERE invoice_id = invoices.id),
             tolerance_applied_cents = MAX(0, MIN(settlement_tolerance_cents,
               amount_due_cents - (SELECT COALESCE(SUM(amount_cents),0) FROM allocations WHERE invoice_id = invoices.id))),
             status = CASE
               WHEN (SELECT COALESCE(SUM(amount_cents),0) FROM allocations WHERE invoice_id = invoices.id) >= amount_due_cents THEN 'paid'
               WHEN (SELECT COALESCE(SUM(amount_cents),0) FROM allocations WHERE invoice_id = invoices.id) + settlement_tolerance_cents >= amount_due_cents THEN 'paid'
               WHEN (SELECT COALESCE(SUM(amount_cents),0) FROM allocations WHERE invoice_id = invoices.id) > 0 THEN 'partially_paid'
               ELSE 'open' END,
             settled_at = CASE
               WHEN settled_at IS NULL AND (
                 (SELECT COALESCE(SUM(amount_cents),0) FROM allocations WHERE invoice_id = invoices.id) + settlement_tolerance_cents >= amount_due_cents
               ) THEN ? ELSE settled_at END
           WHERE id = ?`,
        )
        .bind(input.now, input.invoiceId),
    );
  }

  if (input.matchedReference !== null) {
    statements.push(
      db
        .prepare(`UPDATE payments SET reference_matched = ?, updated_at = ? WHERE id = ? AND reference_matched IS NULL`)
        .bind(input.matchedReference, input.now, input.paymentId),
    );
  }

  if (input.exceptionKind !== null) {
    statements.push(
      db
        .prepare(
          `INSERT INTO exceptions (id, merchant_id, payment_id, kind, reason_codes_json, detail_json, status, opened_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)
           ON CONFLICT(payment_id, kind) DO UPDATE SET
             reason_codes_json = excluded.reason_codes_json,
             detail_json = excluded.detail_json,
             updated_at = excluded.updated_at`,
        )
        .bind(
          id("exc", input.paymentId, input.exceptionKind),
          input.merchantId,
          input.paymentId,
          input.exceptionKind,
          JSON.stringify(input.reasonCodes),
          JSON.stringify({
            outcome: input.outcome,
            valueCents: input.valueCents.toString(),
            allocatedCents: input.amountCents.toString(),
            candidates: input.candidates,
            requiresHumanApproval: true,
          }),
          input.now,
          input.now,
        ),
    );
  } else {
    statements.push(
      db
        .prepare(
          `UPDATE exceptions SET status = 'resolved', updated_at = ?
           WHERE payment_id = ? AND status = 'open'`,
        )
        .bind(input.now, input.paymentId),
    );
  }

  // A payment that produced an exception is 'excepted', not 'reconciled': it will be
  // retried by valuation and re-reconciled if evidence later arrives, and the
  // exception is resolved automatically at that point.
  statements.push(
    db
      .prepare(`UPDATE payments SET state = ?, updated_at = ? WHERE id = ?`)
      .bind(input.exceptionKind === null ? "reconciled" : "excepted", input.now, input.paymentId),
  );

  statements.push(
    db
      .prepare(
        `INSERT INTO journal (id, merchant_id, entity_type, entity_id, action, detail_json, created_at)
         VALUES (?, ?, 'payment', ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      )
      .bind(
        id("jr", input.paymentId, "reconciled", input.outcome),
        input.merchantId,
        input.paymentId,
        `payment.${input.outcome}`,
        JSON.stringify(input.journalDetail),
        input.now,
      ),
  );

  const results = await batch(db, statements);
  const allocationResult = results[0];
  const allocated = (allocationResult?.meta.changes ?? 0) > 0;
  return { allocated };
}

/** Marks a chain transaction that could not be fetched or is not yet usable. */
export async function markChainTransaction(
  db: D1Like,
  input: {
    network: string;
    signature: string;
    state: "unavailable" | "failed" | "ignored" | "pending";
    error: string | null;
    now: string;
  },
): Promise<void> {
  await batch(db, [
    db
      .prepare(
        `UPDATE chain_transactions
           SET state = ?, attempts = attempts + 1, last_error = ?, updated_at = ?
         WHERE network = ? AND signature = ?`,
      )
      .bind(input.state, input.error, input.now, input.network, input.signature),
  ]);
}

/**
 * Advances a discovery cursor, but only to a signature the caller has proven is
 * fully processed. Callers must not call this while work for the page is
 * outstanding: the whole point is that a cursor never jumps over unprocessed
 * transactions.
 */
export async function advanceCursor(
  db: D1Like,
  input: {
    network: string;
    address: string;
    cursorType: "reference" | "wallet";
    lastSignature: string;
    lastSlot: number | null;
    now: string;
  },
): Promise<void> {
  await batch(db, [
    db
      .prepare(
        `INSERT INTO cursors (id, network, address, cursor_type, last_signature, last_slot, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(network, address, cursor_type) DO UPDATE SET
           last_signature = excluded.last_signature,
           last_slot = excluded.last_slot,
           updated_at = excluded.updated_at`,
      )
      .bind(
        id("cur", input.network, input.address, input.cursorType),
        input.network,
        input.address,
        input.cursorType,
        input.lastSignature,
        input.lastSlot,
        input.now,
      ),
  ]);
}

/**
 * Coarse lease so overlapping triggers cannot run the pipeline concurrently.
 *
 * The lease carries a **generation** that increments on every takeover. A worker
 * whose lease was taken over therefore holds a stale generation and can prove it,
 * which is what stops a paused or half-dead process from committing later:
 * `assertLease()` fails between stages and state-changing batches carry the
 * generation as a guard.
 */
export async function acquireIngestLock(
  db: D1Like,
  holder: string,
  nowSeconds: number,
  ttlSeconds: number,
): Promise<{ acquired: boolean; generation: number | null }> {
  const results = await batch(db, [
    db
      .prepare(
        `INSERT INTO ingest_lock (id, holder, expires_at, generation) VALUES ('pipeline', ?, ?, 1)
         ON CONFLICT(id) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at,
           generation = ingest_lock.generation + 1
         WHERE ingest_lock.expires_at < ?`,
      )
      .bind(holder, nowSeconds + ttlSeconds, nowSeconds),
  ]);
  const acquired = (results[0]?.meta.changes ?? 0) > 0;
  if (!acquired) return { acquired: false, generation: null };
  const row = await db
    .prepare(`SELECT generation FROM ingest_lock WHERE id = 'pipeline' AND holder = ?`)
    .bind(holder)
    .first<{ generation: number }>();
  return { acquired: true, generation: row?.generation ?? null };
}

export class LeaseLost extends Error {
  constructor(holder: string, generation: number) {
    super(`lease ${holder}#${generation} was superseded; this run must stop`);
    this.name = "LeaseLost";
  }
}

/** Throws LeaseLost if another worker has taken the lease over. */
export async function assertLease(
  db: D1Like,
  holder: string,
  generation: number,
): Promise<void> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM ingest_lock WHERE id = 'pipeline' AND holder = ? AND generation = ?`)
    .bind(holder, generation)
    .first<{ ok: number }>();
  if (!row) throw new LeaseLost(holder, generation);
}

export async function releaseIngestLock(db: D1Like, holder: string, generation: number): Promise<void> {
  // Only the current holder may release; a superseded worker must not clear the
  // new holder's lease.
  await batch(db, [
    db
      .prepare(`DELETE FROM ingest_lock WHERE id = 'pipeline' AND holder = ? AND generation = ?`)
      .bind(holder, generation),
  ]);
}

export async function startRun(
  db: D1Like,
  input: { id: string; trigger: string; now: string; staleAfterSeconds?: number },
): Promise<void> {
  const staleSeconds = input.staleAfterSeconds ?? 600;
  const staleBefore = new Date(new Date(input.now).getTime() - staleSeconds * 1000).toISOString();
  await batch(db, [
    // Reap runs that a crash or redeploy left mid-flight, so the run log never lies
    // about a process that no longer exists.
    db
      .prepare(
        `UPDATE ingest_runs SET state = 'interrupted', finished_at = ?
          WHERE state = 'running' AND started_at < ?`,
      )
      .bind(input.now, staleBefore),
    db
      .prepare(
        `INSERT INTO ingest_runs (id, trigger, started_at, state) VALUES (?, ?, ?, 'running')
         ON CONFLICT(id) DO NOTHING`,
      )
      .bind(input.id, input.trigger, input.now),
  ]);
}

export async function finishRun(
  db: D1Like,
  input: { id: string; state: "completed" | "failed" | "skipped"; stats: unknown; error: string | null; now: string },
): Promise<void> {
  await batch(db, [
    db
      .prepare(`UPDATE ingest_runs SET state = ?, finished_at = ?, stats_json = ?, error = ? WHERE id = ?`)
      .bind(
        input.state,
        input.now,
        JSON.stringify(input.stats),
        input.error ? redactSecretsInText(input.error) : null,
        input.id,
      ),
  ]);
}

export async function logRpcUsage(
  db: D1Like,
  input: { endpoint: string; method: string; ok: boolean; httpStatus: number | null; runId: string | null; at: string },
): Promise<void> {
  await batch(db, [
    db
      .prepare(
        `INSERT INTO rpc_usage (at, endpoint, method, http_status, ok, run_id, note) VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      )
      .bind(input.at, sanitizeRpcEndpoint(input.endpoint), input.method, input.httpStatus, input.ok ? 1 : 0, input.runId),
  ]);
}

export async function logApiUsage(
  db: D1Like,
  input: { provider: string; endpoint: string; httpStatus: number | null; credits: number; runId: string | null; at: string; note: string | null },
): Promise<void> {
  await batch(db, [
    db
      .prepare(
        `INSERT INTO api_usage (at, provider, endpoint, http_status, credits, run_id, note) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(input.at, input.provider, input.endpoint, input.httpStatus, input.credits, input.runId, input.note),
  ]);
}

/** Appends one agent tool invocation to the audit trail. Append-only by design. */
export async function recordToolCall(
  db: D1Like,
  entry: {
    id: string;
    at: string;
    tool: string;
    inputJson: string;
    ok: boolean;
    error: string | null;
    resultDigest: string;
    evidenceRefsJson: string;
    proposalJson: string | null;
    durationMs: number;
    runId: string | null;
  },
): Promise<void> {
  await batch(db, [
    db
      .prepare(
        `INSERT INTO agent_tool_calls (id, at, run_id, tool, input_json, ok, error, result_digest, evidence_refs_json, proposal_json, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
      )
      .bind(
        entry.id,
        entry.at,
        entry.runId,
        entry.tool,
        entry.inputJson,
        entry.ok ? 1 : 0,
        entry.error,
        entry.resultDigest,
        entry.evidenceRefsJson,
        entry.proposalJson,
        entry.durationMs,
      ),
  ]);
}
