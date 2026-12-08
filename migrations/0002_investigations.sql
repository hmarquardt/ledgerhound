-- Phase 2: autonomous investigation, deterministic action enforcement, and
-- lease fencing for stale workers.
--
-- Every table here is additive. Nothing in migration 0001 is rewritten, so the
-- Phase 1 accounting schema and its invariants are untouched.

-- Fencing token: a superseded pipeline run must not commit.
ALTER TABLE ingest_lock ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;

-- Exceptions gain a content fingerprint so unchanged exceptions are not
-- re-investigated. Repeated inference over identical inputs is exactly the waste
-- the Phase 2 budget forbids.
ALTER TABLE exceptions ADD COLUMN fingerprint TEXT;

CREATE TABLE investigations (
  id                TEXT PRIMARY KEY,
  merchant_id       TEXT NOT NULL,
  exception_id      TEXT NOT NULL,
  payment_id        TEXT NOT NULL,
  -- Why this investigation exists: exception_new | exception_changed | operator.
  trigger           TEXT NOT NULL,
  state             TEXT NOT NULL,
  attempts          INTEGER NOT NULL DEFAULT 0,
  fingerprint       TEXT NOT NULL,
  lease_holder      TEXT,
  lease_expires_at  INTEGER,
  -- Turn / tool-call / cost counters are persisted so an execution that runs out
  -- of wall clock resumes against the same budget instead of starting over.
  turns_used        INTEGER NOT NULL DEFAULT 0,
  tool_calls_used   INTEGER NOT NULL DEFAULT 0,
  price_calls_used  INTEGER NOT NULL DEFAULT 0,
  cost_micros       INTEGER NOT NULL DEFAULT 0,
  -- Provider-facing conversation state for a resumable run (never chain-of-thought).
  context_json      TEXT,
  disposition       TEXT,
  defer_reason      TEXT,
  error             TEXT,
  model             TEXT,
  provider          TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  finished_at       TEXT,
  -- One investigation per (exception, content fingerprint): re-running the same
  -- unchanged inputs is prevented by the database, not by a convention.
  UNIQUE(exception_id, fingerprint)
);
CREATE INDEX idx_investigations_state ON investigations(merchant_id, state);
CREATE INDEX idx_investigations_payment ON investigations(payment_id);
CREATE INDEX idx_investigations_lease ON investigations(state, lease_expires_at);

-- Append-only execution timeline. The UI renders exactly this, in order, and the
-- report cites it: nothing about the timeline is synthesised at render time.
CREATE TABLE investigation_events (
  seq               INTEGER PRIMARY KEY AUTOINCREMENT,
  id                TEXT NOT NULL UNIQUE,
  investigation_id  TEXT NOT NULL REFERENCES investigations(id),
  at                TEXT NOT NULL,
  type              TEXT NOT NULL,
  summary           TEXT NOT NULL,
  detail_json       TEXT NOT NULL
);
CREATE INDEX idx_events_investigation ON investigation_events(investigation_id, seq);

-- Immutable evidence captured *during* an investigation (market samples, chain
-- facts). Separate from payment_evidence, which is the raw RPC payload captured at
-- ingestion: this records what the agent actually looked at, with its source,
-- timestamp, endpoint and digest.
CREATE TABLE investigation_evidence (
  id                TEXT PRIMARY KEY,
  investigation_id  TEXT NOT NULL REFERENCES investigations(id),
  at                TEXT NOT NULL,
  kind              TEXT NOT NULL,
  source_ref        TEXT NOT NULL,
  endpoint          TEXT,
  as_of_unix        INTEGER,
  payload_json      TEXT NOT NULL,
  payload_sha256    TEXT NOT NULL,
  UNIQUE(investigation_id, id)
);
CREATE INDEX idx_inv_evidence ON investigation_evidence(investigation_id, at);

-- One validated finding per investigation.
CREATE TABLE findings (
  investigation_id  TEXT PRIMARY KEY REFERENCES investigations(id),
  schema_version    TEXT NOT NULL,
  payload_json      TEXT NOT NULL,
  disposition       TEXT NOT NULL,
  requires_approval INTEGER NOT NULL,
  model             TEXT NOT NULL,
  provider          TEXT NOT NULL,
  validated_at      TEXT NOT NULL
);

-- A recommendation with a lifecycle. The proposal is immutable apart from its
-- decision fields, which are written once, guarded by state = 'awaiting_approval'.
CREATE TABLE proposals (
  id                TEXT PRIMARY KEY,
  investigation_id  TEXT NOT NULL REFERENCES investigations(id),
  merchant_id       TEXT NOT NULL,
  payment_id        TEXT NOT NULL,
  invoice_id        TEXT,
  kind              TEXT NOT NULL,
  amount_cents      INTEGER NOT NULL,
  tolerance_cents   INTEGER NOT NULL DEFAULT 0,
  policy_id         TEXT NOT NULL,
  state             TEXT NOT NULL,
  gate_json         TEXT NOT NULL,
  -- Accounting basis captured when the proposal was made, so a decision can prove
  -- the world has not moved underneath it.
  basis_json        TEXT NOT NULL,
  rationale         TEXT NOT NULL,
  evidence_refs_json TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  decided_at        TEXT,
  decided_by        TEXT,
  decision_note     TEXT,
  applied_allocation_id TEXT,
  UNIQUE(investigation_id)
);
-- Append-only record of every decision on a proposal: who, when, under which
-- policy, what the gate said, and what accounting rows resulted. This is the
-- immutable audit a reviewer reads; proposals themselves are never deleted.
CREATE TABLE proposal_decisions (
  id                TEXT PRIMARY KEY,
  proposal_id       TEXT NOT NULL REFERENCES proposals(id),
  investigation_id  TEXT NOT NULL,
  decision          TEXT NOT NULL,
  decided_by        TEXT NOT NULL,
  note              TEXT,
  policy_id         TEXT NOT NULL,
  gate_json         TEXT NOT NULL,
  allocation_id     TEXT,
  journal_id        TEXT,
  at                TEXT NOT NULL
);
CREATE INDEX idx_proposal_decisions ON proposal_decisions(proposal_id, at);

-- Inference accounting, separate from CoinGecko credits on purpose: mixing an API
-- credit with a dollar of inference spending is how budgets get lost.
CREATE TABLE model_usage (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  at                TEXT NOT NULL,
  investigation_id  TEXT,
  provider          TEXT NOT NULL,
  model             TEXT NOT NULL,
  turn              INTEGER NOT NULL,
  prompt_tokens     INTEGER,
  completion_tokens INTEGER,
  latency_ms        INTEGER NOT NULL,
  cost_micros       INTEGER NOT NULL,
  cost_reported     INTEGER NOT NULL DEFAULT 0,
  ok                INTEGER NOT NULL,
  error             TEXT
);
CREATE INDEX idx_model_usage_at ON model_usage(at);

