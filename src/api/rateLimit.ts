/**
 * Durable, database-backed rate limiting for the administrative surface.
 *
 * WHY DURABLE: a Worker isolate is short-lived and a colo-local counter would reset on every cold
 * start and never see the other colos, which makes it useless against exactly the attacks that
 * matter — a script guessing the admin token, or a runaway client creating invoices or triggering
 * inference sweeps faster than a human can react.
 *
 * WHY FIXED WINDOWS: a sliding log costs a row per request forever. The budgets are coarse
 * (ten logins per quarter hour) so a boundary effect can at most allow one extra burst, which is
 * well inside what the credential strength and the audit trail already tolerate.
 *
 * Failure policy, stated because it is a real trade-off: if the counter cannot be written (D1
 * error), the request is allowed. Locking an owner out of their own books because a counter table
 * hiccuped is a worse failure than briefly allowing an extra request, and the *authorisation* check
 * never depends on this module.
 */

import type { D1Like } from "../db/d1.ts";

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly used: number;
  readonly limit: number;
  readonly retryAfterSeconds: number;
}

export interface RateLimitPolicy {
  readonly bucket: string;
  readonly limit: number;
  readonly windowSeconds: number;
}

/** Login attempts per client per quarter hour: ten is generous for a person, thin for a script. */
export const LOGIN_POLICY = (client: string): RateLimitPolicy => ({
  bucket: `login:${client}`,
  limit: 10,
  windowSeconds: 900,
});

/** Authenticated writes: invoice creation, decisions, ingest, investigation sweeps. */
export const WRITE_POLICY = (client: string): RateLimitPolicy => ({
  bucket: `write:${client}`,
  limit: 60,
  windowSeconds: 60,
});

/** Inference-triggering operations are the expensive ones, so they get their own small budget. */
export const EXPENSIVE_POLICY = (client: string): RateLimitPolicy => ({
  bucket: `expensive:${client}`,
  limit: 6,
  windowSeconds: 300,
});

export async function consume(
  db: D1Like,
  policy: RateLimitPolicy,
  nowSeconds: number,
): Promise<RateLimitDecision> {
  const windowStart = Math.floor(nowSeconds / policy.windowSeconds) * policy.windowSeconds;
  const retryAfterSeconds = windowStart + policy.windowSeconds - nowSeconds;
  try {
    const row = await db
      .prepare(
        `INSERT INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1)
         ON CONFLICT(bucket, window_start) DO UPDATE SET count = count + 1
         RETURNING count`,
      )
      .bind(policy.bucket, windowStart)
      .first<{ count: number }>();
    const used = row?.count ?? 1;
    return { allowed: used <= policy.limit, used, limit: policy.limit, retryAfterSeconds };
  } catch {
    // See the failure policy above: the authorisation check never depends on this.
    return { allowed: true, used: 0, limit: policy.limit, retryAfterSeconds };
  }
}

/** Best-effort housekeeping, run from the scheduled handler rather than on a request path. */
export async function pruneRateLimits(db: D1Like, nowSeconds: number): Promise<void> {
  try {
    await db.prepare(`DELETE FROM rate_limits WHERE window_start < ?`).bind(nowSeconds - 7200).run();
  } catch {
    // Nothing depends on the prune succeeding.
  }
}
