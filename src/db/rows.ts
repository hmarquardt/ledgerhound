/** Row shapes as they come back from D1. Amounts are TEXT for bigint values. */

export interface MerchantRow {
  id: string;
  display_name: string;
  wallet_address: string;
  network: string;
  policy_json: string;
  created_at: string;
  updated_at: string;
}

export interface CustomerRow {
  id: string;
  merchant_id: string;
  display_name: string;
  email: string | null;
  note: string | null;
  created_at: string;
}

export interface InvoiceRow {
  id: string;
  merchant_id: string;
  customer_id: string | null;
  invoice_number: string;
  currency: string;
  amount_due_cents: number;
  reference: string;
  accepted_mints_json: string;
  memo_label: string;
  status: string;
  settlement_tolerance_cents: number;
  paid_cents: number;
  tolerance_applied_cents: number;
  issued_at: string;
  due_at: string | null;
  settled_at: string | null;
  created_at: string;
}

export interface ChainTransactionRow {
  id: string;
  network: string;
  signature: string;
  address: string;
  source: string;
  slot: number | null;
  block_time: number | null;
  confirmation: string | null;
  state: string;
  attempts: number;
  last_error: string | null;
  first_seen_at: string;
  updated_at: string;
}

export interface PaymentRow {
  id: string;
  merchant_id: string;
  network: string;
  signature: string;
  transfer_index: number;
  ingest_key: string;
  slot: number;
  block_time: number | null;
  confirmation_status: string;
  fee_payer: string | null;
  from_account: string | null;
  from_owner: string | null;
  to_account: string | null;
  to_owner: string | null;
  mint: string;
  mint_decimals: number;
  amount_minor: string;
  memo: string | null;
  reference_matched: string | null;
  references_json: string;
  state: string;
  value_cents: number | null;
  valuation_reason: string | null;
  valuation_attempts: number;
  evidence_id: string;
  created_at: string;
  updated_at: string;
}

export interface ExceptionRow {
  id: string;
  merchant_id: string;
  payment_id: string;
  kind: string;
  reason_codes_json: string;
  detail_json: string;
  status: string;
  opened_at: string;
  updated_at: string;
}

export interface JournalRow {
  seq: number;
  id: string;
  merchant_id: string;
  entity_type: string;
  entity_id: string;
  action: string;
  detail_json: string;
  created_at: string;
}

export interface CursorRow {
  id: string;
  network: string;
  address: string;
  cursor_type: string;
  last_signature: string | null;
  last_slot: number | null;
  updated_at: string;
}

export interface PaymentView extends PaymentRow {
  allocated_cents: number | null;
  excess_cents: number | null;
  invoice_id: string | null;
  invoice_number: string | null;
}
