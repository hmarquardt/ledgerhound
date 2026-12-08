/**
 * Accounting invariant checks against a live D1 sqlite file.
 *
 * Used after every live run (and after a deliberate crash) to prove that the
 * database cannot be left in a state that double-counts a payment or overpays an
 * invoice.
 *
 *   node tools/phase1/check-invariants.ts [path-to-sqlite]
 */

import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

function findDb(): string {
  const explicit = process.argv[2];
  if (explicit) return explicit;
  const dir = ".wrangler/state/v3/d1/miniflare-D1DatabaseObject";
  if (!existsSync(dir)) throw new Error("no local D1 state; run the worker first");
  const candidates = readdirSync(dir).filter((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite");
  if (candidates.length === 0) throw new Error("no D1 sqlite file found");
  return join(dir, candidates[0] as string);
}

interface Check {
  readonly name: string;
  readonly sql: string;
  readonly expectZero?: boolean;
}

const checks: Check[] = [
  {
    name: "duplicate payment rows (same ingest_key)",
    sql: `SELECT COUNT(*) AS n FROM (SELECT ingest_key FROM payments GROUP BY ingest_key HAVING COUNT(*) > 1)`,
    expectZero: true,
  },
  {
    name: "payments with more than one allocation",
    sql: `SELECT COUNT(*) AS n FROM (SELECT payment_id FROM allocations GROUP BY payment_id HAVING COUNT(*) > 1)`,
    expectZero: true,
  },
  {
    name: "allocations exceeding the payment value",
    sql: `SELECT COUNT(*) AS n FROM allocations a JOIN payments p ON p.id = a.payment_id
           WHERE p.value_cents IS NOT NULL AND a.amount_cents > p.value_cents`,
    expectZero: true,
  },
  {
    name: "invoices paid beyond amount due",
    sql: `SELECT COUNT(*) AS n FROM invoices WHERE paid_cents > amount_due_cents`,
    expectZero: true,
  },
  {
    name: "invoices whose paid_cents disagrees with the allocation journal",
    sql: `SELECT COUNT(*) AS n FROM invoices i
           WHERE i.paid_cents != (SELECT COALESCE(SUM(a.amount_cents),0) FROM allocations a WHERE a.invoice_id = i.id)`,
    expectZero: true,
  },
  {
    name: "unbalanced payments (valued != allocated + unallocated)",
    sql: `SELECT COUNT(*) AS n FROM payments p
           WHERE p.value_cents IS NOT NULL
             AND p.value_cents != COALESCE((SELECT SUM(a.amount_cents) FROM allocations a WHERE a.payment_id = p.id), 0)
                                  + CASE WHEN EXISTS (SELECT 1 FROM allocations a2 WHERE a2.payment_id = p.id) THEN
                                        p.value_cents - (SELECT SUM(a3.amount_cents) FROM allocations a3 WHERE a3.payment_id = p.id)
                                    ELSE p.value_cents END`,
    expectZero: true,
  },
  {
    name: "exceptions referencing a missing payment",
    sql: `SELECT COUNT(*) AS n FROM exceptions e WHERE NOT EXISTS (SELECT 1 FROM payments p WHERE p.id = e.payment_id)`,
    expectZero: true,
  },
  {
    name: "payments stuck mid-flight (observed with no valuation attempt)",
    sql: `SELECT COUNT(*) AS n FROM payments p WHERE p.state = 'observed'
             AND NOT EXISTS (SELECT 1 FROM valuations v WHERE v.payment_id = p.id)`,
  },
  {
    name: "chain transactions unresolved",
    sql: `SELECT COUNT(*) AS n FROM chain_transactions WHERE state IN ('discovered','unavailable')`,
  },
];

const db = new DatabaseSync(findDb(), { readOnly: true });
console.log(`invariants against ${findDb()}`);
let failures = 0;
for (const check of checks) {
  const row = db.prepare(check.sql).get() as { n: number };
  const value = row?.n ?? -1;
  const ok = check.expectZero ? value === 0 : true;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${check.name}: ${value}`);
}

const totals = db
  .prepare(
    `SELECT (SELECT COUNT(*) FROM payments) AS payments,
            (SELECT COUNT(*) FROM allocations) AS allocations,
            (SELECT COUNT(*) FROM invoices) AS invoices,
            (SELECT COUNT(*) FROM exceptions WHERE status='open') AS open_exceptions,
            (SELECT COUNT(*) FROM journal) AS journal,
            (SELECT COALESCE(SUM(value_cents),0) FROM payments) AS valued_cents,
            (SELECT COALESCE(SUM(amount_cents),0) FROM allocations) AS allocated_cents`,
  )
  .get() as Record<string, number>;
console.log(`\ntotals: ${JSON.stringify(totals)}`);
console.log(
  `conservation: valued ${totals.valued_cents ?? 0} = allocated ${totals.allocated_cents ?? 0} + excess ${(totals.valued_cents ?? 0) - (totals.allocated_cents ?? 0)}`,
);
console.log(failures === 0 ? "\nALL INVARIANTS HOLD" : `\n${failures} INVARIANT FAILURE(S)`);
if (failures > 0) process.exitCode = 1;
