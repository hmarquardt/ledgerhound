/**
 * A D1-compatible adapter over node:sqlite.
 *
 * Purpose: let the test suite run the *real* migrations and the *real* SQL against
 * real SQLite constraints, without a Workers runtime. batch() opens an explicit
 * transaction and rolls back on the first failure, mirroring D1's documented
 * all-or-nothing behaviour, so atomicity and idempotency are actually tested
 * rather than assumed.
 */

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import type { D1Like, D1Result, D1Statement } from "../../src/db/d1.ts";

export class SqliteStatement implements D1Statement {
  readonly #db: DatabaseSync;
  readonly #sql: string;
  readonly #params: unknown[];

  constructor(db: DatabaseSync, sql: string, params: unknown[] = []) {
    this.#db = db;
    this.#sql = sql;
    this.#params = params;
  }

  bind(...values: unknown[]): D1Statement {
    return new SqliteStatement(this.#db, this.#sql, values);
  }

  #statement() {
    return this.#db.prepare(this.#sql);
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const row = this.#statement().get(...(this.#params as never[]));
    return (row as T | undefined) ?? null;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const rows = this.#statement().all(...(this.#params as never[])) as T[];
    return { results: rows, success: true, meta: {} };
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const info = this.#statement().run(...(this.#params as never[]));
    return {
      results: [],
      success: true,
      meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
    };
  }
}

export class SqliteD1 implements D1Like {
  readonly db: DatabaseSync;
  /** Counts batch() calls so tests can assert transaction usage. */
  batchCount = 0;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  prepare(query: string): D1Statement {
    return new SqliteStatement(this.db, query);
  }

  async batch<T = Record<string, unknown>>(statements: D1Statement[]): Promise<D1Result<T>[]> {
    this.batchCount += 1;
    this.db.exec("BEGIN IMMEDIATE");
    const results: D1Result<T>[] = [];
    try {
      for (const statement of statements) {
        results.push((await statement.run()) as D1Result<T>);
      }
      this.db.exec("COMMIT");
      return results;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async exec(query: string): Promise<unknown> {
    this.db.exec(query);
    return null;
  }
}

/**
 * Builds a database from the real migrations.
 *
 * Every `migrations/*.sql` file is applied in filename order, exactly as
 * `wrangler d1 migrations apply` does, so a test can never pass against a schema
 * that the deployed database does not have. Pass an explicit path only when a test
 * wants to prove something about one migration in isolation.
 */
export function freshDatabase(migrationPath?: string): SqliteD1 {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  if (migrationPath) {
    db.exec(readFileSync(migrationPath, "utf8"));
    return new SqliteD1(db);
  }
  const files = readdirSync("migrations")
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of files) {
    db.exec(readFileSync(`migrations/${file}`, "utf8"));
  }
  return new SqliteD1(db);
}
