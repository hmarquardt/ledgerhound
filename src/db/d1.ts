/**
 * A minimal structural interface for D1.
 *
 * The repository code depends on this shape only, so the identical SQL runs
 * against:
 *   - Cloudflare D1 in the Worker (real D1, real transactions via batch()), and
 *   - node:sqlite in the test suite (real SQLite, real constraints),
 * which is how the schema, the idempotency keys and the atomic batches are
 * actually exercised rather than mocked.
 */

export interface D1Meta {
  readonly changes?: number;
  readonly last_row_id?: number;
  readonly duration?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  readonly results: T[];
  readonly success: boolean;
  readonly meta: D1Meta;
}

export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface D1Like {
  prepare(query: string): D1Statement;
  /**
   * Runs the statements in order inside ONE SQLite transaction. If any statement
   * fails, none of the changes take effect (Cloudflare D1 documented behaviour).
   * Transaction-control statements must not be included.
   */
  batch<T = Record<string, unknown>>(statements: D1Statement[]): Promise<D1Result<T>[]>;
  exec?(query: string): Promise<unknown>;
}

/** Errors worth retrying: transient transport/platform failures, not constraint hits. */
const RETRYABLE = [
  "network connection lost",
  "storage caused object to be reset",
  "reset because its code was updated",
  "internal error",
  "database is locked",
  "too many requests",
  "timed out",
];

export function isRetryableDbError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return RETRYABLE.some((needle) => message.includes(needle));
}

export interface RetryOptions {
  readonly attempts?: number;
  readonly baseDelayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Exponential backoff with jitter, per D1's retry guidance. */
export async function retryDb<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = options.attempts ?? 4;
  const base = options.baseDelayMs ?? 50;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isRetryableDbError(error) || attempt === attempts) break;
      const delay = base * 2 ** (attempt - 1);
      await sleep(delay + Math.floor(Math.random() * base));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function first<T>(db: D1Like, sql: string, ...params: unknown[]): Promise<T | null> {
  return retryDb(() => db.prepare(sql).bind(...params).first<T>());
}

export async function all<T>(db: D1Like, sql: string, ...params: unknown[]): Promise<T[]> {
  const result = await retryDb(() => db.prepare(sql).bind(...params).all<T>());
  return result.results ?? [];
}

export async function run(db: D1Like, sql: string, ...params: unknown[]): Promise<D1Result> {
  return retryDb(() => db.prepare(sql).bind(...params).run());
}

/**
 * Executes an atomic batch. Retries are safe *only* because every statement in
 * the batch is written to be idempotent (unique keys + ON CONFLICT DO NOTHING),
 * which is a precondition the callers must honour.
 */
export async function batch(
  db: D1Like,
  statements: D1Statement[],
): Promise<D1Result<Record<string, unknown>>[]> {
  if (statements.length === 0) return [];
  return retryDb(() => db.batch(statements));
}
