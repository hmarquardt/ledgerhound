-- Durable request counters for the administrative surface.
--
-- WHY THE DATABASE: an in-isolate counter resets on every cold start and is per-colo, so it is
-- not a control — it is a decoration. The point of rate limiting here is to bound credential
-- guessing on /login and to stop a runaway client multiplying writes (or inference spend) faster
-- than a human could notice.
--
-- Fixed windows are deliberate: a sliding-window log would cost a row per request forever, and
-- the budgets below are coarse enough that boundary effects do not matter.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket        TEXT NOT NULL,
  window_start  INTEGER NOT NULL,
  count         INTEGER NOT NULL,
  PRIMARY KEY (bucket, window_start)
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(window_start);
