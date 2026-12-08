-- LedgerHound initial schema.
--
-- Design rules encoded here, not just in application code:
--   * payments.ingest_key is UNIQUE, so double ingestion is impossible at storage level;
--   * allocations.payment_id is UNIQUE, so one payment can never be applied twice;
--   * evidence, valuations and journal rows are append-only (no UPDATE paths);
--   * every write path has an idempotency key, because D1 may commit a write even
--     when the client times out (documented D1 behaviour).

CREATE TABLE merchants (
  id                     TEXT PRIMARY KEY,
  display_name           TEXT NOT NULL,
  wallet_address         TEXT NOT NULL UNIQUE,
  network                TEXT NOT NULL,
  policy_json            TEXT NOT NULL,
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL
);

CREATE TABLE customers (
  id          TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id),
  display_name TEXT NOT NULL,
  email       TEXT,
  note        TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_customers_merchant ON customers(merchant_id);

CREATE TABLE customer_wallets (
  id          TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  address     TEXT NOT NULL,
  label       TEXT,
  created_at  TEXT NOT NULL,
  UNIQUE(customer_id, address)
);

CREATE TABLE invoices (
  id                          TEXT PRIMARY KEY,
  merchant_id                 TEXT NOT NULL REFERENCES merchants(id),
  customer_id                 TEXT REFERENCES customers(id),
  invoice_number              TEXT NOT NULL,
  currency                    TEXT NOT NULL,
  amount_due_cents            INTEGER NOT NULL,
  reference                   TEXT NOT NULL UNIQUE,
  accepted_mints_json         TEXT NOT NULL,
  memo_label                  TEXT NOT NULL,
  status                      TEXT NOT NULL,
  settlement_tolerance_cents  INTEGER NOT NULL DEFAULT 0,
  paid_cents                  INTEGER NOT NULL DEFAULT 0,
  tolerance_applied_cents     INTEGER NOT NULL DEFAULT 0,
  issued_at                   TEXT NOT NULL,
  due_at                      TEXT,
  settled_at                  TEXT,
  created_at                  TEXT NOT NULL,
  UNIQUE(merchant_id, invoice_number)
);
CREATE INDEX idx_invoices_status ON invoices(merchant_id, status);

CREATE TABLE chain_transactions (
  id            TEXT PRIMARY KEY,
  network       TEXT NOT NULL,
  signature     TEXT NOT NULL,
  address       TEXT NOT NULL,
  source        TEXT NOT NULL,
  slot          INTEGER,
  block_time    INTEGER,
  confirmation  TEXT,
  state         TEXT NOT NULL,
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  first_seen_at TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE(network, signature, address)
);
CREATE INDEX idx_chain_state ON chain_transactions(network, address, state);

CREATE TABLE payments (
  id                   TEXT PRIMARY KEY,
  merchant_id          TEXT NOT NULL REFERENCES merchants(id),
  network              TEXT NOT NULL,
  signature            TEXT NOT NULL,
  transfer_index       INTEGER NOT NULL,
  ingest_key           TEXT NOT NULL UNIQUE,
  slot                 INTEGER NOT NULL,
  block_time           INTEGER,
  confirmation_status  TEXT NOT NULL,
  fee_payer            TEXT,
  from_account         TEXT,
  from_owner           TEXT,
  to_account           TEXT,
  to_owner             TEXT,
  mint                 TEXT NOT NULL,
  mint_decimals        INTEGER NOT NULL,
  amount_minor         TEXT NOT NULL,
  memo                 TEXT,
  reference_matched    TEXT,
  references_json      TEXT NOT NULL,
  state                TEXT NOT NULL,
  value_cents          INTEGER,
  valuation_reason     TEXT,
  valuation_attempts   INTEGER NOT NULL DEFAULT 0,
  evidence_id          TEXT NOT NULL,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  UNIQUE(network, signature, transfer_index)
);
CREATE INDEX idx_payments_state ON payments(merchant_id, state);
CREATE INDEX idx_payments_invoice_ref ON payments(reference_matched);

-- Append-only raw chain payloads. Never updated, never deleted.
CREATE TABLE payment_evidence (
  id            TEXT PRIMARY KEY,
  payment_id    TEXT NOT NULL REFERENCES payments(id),
  network       TEXT NOT NULL,
  signature     TEXT NOT NULL,
  captured_at   TEXT NOT NULL,
  source        TEXT NOT NULL,
  rpc_endpoint  TEXT,
  payload_json  TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  UNIQUE(id)
);
CREATE INDEX idx_evidence_payment ON payment_evidence(payment_id);

-- Append-only valuation attempts. A retry adds a row; it never rewrites history.
CREATE TABLE valuations (
  id                  TEXT PRIMARY KEY,
  payment_id          TEXT NOT NULL REFERENCES payments(id),
  attempt             INTEGER NOT NULL,
  status              TEXT NOT NULL,
  reason_code         TEXT,
  value_cents         INTEGER,
  value_usd_micros    TEXT,
  source              TEXT,
  endpoint            TEXT,
  price_usd_micros    TEXT,
  price_as_of_unix    INTEGER,
  retrieved_at_unix   INTEGER,
  skew_seconds        INTEGER,
  detail              TEXT,
  created_at          TEXT NOT NULL,
  UNIQUE(payment_id, attempt)
);

-- One allocation per payment, enforced by the database.
CREATE TABLE allocations (
  id                     TEXT PRIMARY KEY,
  payment_id             TEXT NOT NULL UNIQUE REFERENCES payments(id),
  invoice_id             TEXT NOT NULL REFERENCES invoices(id),
  amount_cents           INTEGER NOT NULL,
  tolerance_applied_cents INTEGER NOT NULL DEFAULT 0,
  reason                 TEXT NOT NULL,
  created_at             TEXT NOT NULL
);
CREATE INDEX idx_allocations_invoice ON allocations(invoice_id);

CREATE TABLE exceptions (
  id             TEXT PRIMARY KEY,
  merchant_id    TEXT NOT NULL,
  payment_id     TEXT NOT NULL REFERENCES payments(id),
  kind           TEXT NOT NULL,
  reason_codes_json TEXT NOT NULL,
  detail_json    TEXT NOT NULL,
  status         TEXT NOT NULL,
  opened_at      TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE(payment_id, kind)
);
CREATE INDEX idx_exceptions_status ON exceptions(merchant_id, status);

-- Immutable reconciliation journal: every accounting action, in order.
CREATE TABLE journal (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  id          TEXT NOT NULL UNIQUE,
  merchant_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  action      TEXT NOT NULL,
  detail_json TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_journal_entity ON journal(entity_type, entity_id);

CREATE TABLE cursors (
  id             TEXT PRIMARY KEY,
  network        TEXT NOT NULL,
  address        TEXT NOT NULL,
  cursor_type    TEXT NOT NULL,
  last_signature TEXT,
  last_slot      INTEGER,
  updated_at     TEXT NOT NULL,
  UNIQUE(network, address, cursor_type)
);

CREATE TABLE ingest_runs (
  id          TEXT PRIMARY KEY,
  trigger     TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  state       TEXT NOT NULL,
  stats_json  TEXT,
  error       TEXT
);

-- Single-row lease so overlapping cron invocations cannot stampede the pipeline.
CREATE TABLE ingest_lock (
  id         TEXT PRIMARY KEY,
  holder     TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE rpc_usage (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL,
  endpoint    TEXT NOT NULL,
  method      TEXT NOT NULL,
  http_status INTEGER,
  ok          INTEGER NOT NULL,
  run_id      TEXT,
  note        TEXT
);

CREATE TABLE api_usage (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL,
  provider    TEXT NOT NULL,
  endpoint    TEXT NOT NULL,
  http_status INTEGER,
  credits     INTEGER NOT NULL,
  run_id      TEXT,
  note        TEXT
);

-- Append-only audit of the agent integration boundary.
CREATE TABLE agent_tool_calls (
  id            TEXT PRIMARY KEY,
  at            TEXT NOT NULL,
  run_id        TEXT,
  tool          TEXT NOT NULL,
  input_json    TEXT NOT NULL,
  ok            INTEGER NOT NULL,
  error         TEXT,
  result_digest TEXT,
  evidence_refs_json TEXT NOT NULL,
  proposal_json TEXT,
  duration_ms   INTEGER
);
CREATE INDEX idx_tool_calls_tool ON agent_tool_calls(tool, at);
