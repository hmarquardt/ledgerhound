/**
 * Exports the demonstration snapshot as SQL.
 *
 * WHAT THIS IS: a sanitised, reproducible copy of rows that were produced by the real pipeline on
 * real Devnet transactions — the payments, the immutable evidence, the valuations, the
 * exceptions, and the genuine Phase 2.1 model-led investigations with their findings, events,
 * market-evidence captures, proposals and decisions.
 *
 * WHAT IT IS NOT: a fixture. Nothing on the public demonstration is invented here; this tool only
 * moves rows between databases so the same evidence can be reviewed on a hosted deployment. The
 * header it writes says so, and the file is committed.
 *
 *   node tools/phase3/export-demo-snapshot.ts --db <sqlite> --out evidence/phase3/demo-snapshot.sql
 */

import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";

/** Dependency order: a child row must never precede its parent (D1 enforces foreign keys). */
const TABLES = [
  "merchants",
  "invoices",
  "payment_evidence",
  "payments",
  "valuations",
  "exceptions",
  "journal",
  "allocations",
  "investigations",
  "investigation_events",
  "investigation_evidence",
  "findings",
  "proposals",
  "proposal_decisions",
  "model_usage",
  "agent_tool_calls",
] as const;

function arg(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? null) : null;
}

function literal(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean") return value ? "1" : "0";
  if (value instanceof Uint8Array) return `X'${Buffer.from(value).toString("hex")}'`;
  return `'${String(value).replace(/'/g, "''")}'`;
}

function main(): void {
  const dbPath = arg("db");
  const outPath = arg("out") ?? "evidence/phase3/demo-snapshot.sql";
  if (!dbPath) {
    console.error("usage: node tools/phase3/export-demo-snapshot.ts --db <sqlite> [--out <file>]");
    process.exitCode = 1;
    return;
  }
  // `--exclude-signature <sig>` leaves one payment's investigation out of the snapshot, so a
  // fresh deployment can run that case itself and prove hosted inference end to end rather
  // than inheriting a trace. Child rows are excluded with their parent.
  const excludeSignature = arg("exclude-investigation-signature");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const excludedInvestigations = new Set<string>();
  if (excludeSignature) {
    const rows = db
      .prepare(`SELECT i.id FROM investigations i JOIN payments p ON p.id = i.payment_id WHERE p.signature = ?`)
      .all(excludeSignature) as Array<{ id: string }>;
    for (const row of rows) excludedInvestigations.add(row.id);
  }
  const lines: string[] = [
    "-- LedgerHound demonstration snapshot",
    `-- Generated ${new Date().toISOString()} from ${dbPath}`,
    "--",
    "-- Provenance: every payment below is a Solana Devnet transaction captured from RPC; every",
    "-- valuation, exception and journal row was written by the real pipeline; every investigation",
    "-- was run by a real model through the real runner (see docs/PHASE_2_1_MODEL_EVALUATION.md).",
    "-- Customers, cursors, leases and usage ledgers are deliberately excluded: they are deployment",
    "-- state, not demonstration evidence.",
    "PRAGMA foreign_keys=OFF;",
  ];
  let total = 0;
  for (const table of TABLES) {
    let rows: Record<string, unknown>[];
    try {
      rows = db.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
    } catch {
      continue;
    }
    const filtered =
      excludedInvestigations.size === 0
        ? rows
        : rows.filter((row) => {
            const key = row.investigation_id ?? row.id;
            return typeof key !== "string" || !excludedInvestigations.has(key);
          });
    if (filtered.length === 0) continue;
    lines.push(`-- ${table}: ${rows.length} row(s)`);
    for (const row of filtered) {
      const columns = Object.keys(row);
      const values = columns.map((column) => literal(row[column]));
      lines.push(`INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES (${values.join(", ")});`);
    }
    total += filtered.length;
  }
  lines.push("PRAGMA foreign_keys=ON;");
  writeFileSync(outPath, `${lines.join("\n")}\n`);
  console.log(`wrote ${total} row(s) across ${TABLES.length} tables to ${outPath}`);
}

main();
