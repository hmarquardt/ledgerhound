/**
 * Moves Devnet SOL between the local harness wallets.
 *
 * WHY THIS EXISTS: the RPC faucet is closed on this cluster (HTTP 410, see docs/SOURCE_REGISTRY.md)
 * and the web faucet needs a Turnstile token, so a customer wallet that needs a little Devnet SOL
 * to make a genuine payment has to get it from another wallet we already hold. Nothing here carries
 * monetary value, and nothing here is imported by `src/`: the hosted application still cannot sign
 * anything.
 *
 *   node tools/devnet-sim/topup.ts --from merchant --to customer_a --sol 0.12
 */

import { SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { join } from "node:path";
import { EVIDENCE_DIR, connection, explorerUrlFor, loadLocalKeypair, solToLamports, withRetry, writeJson } from "./lib.ts";
import type { LocalRole } from "./lib.ts";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  const from = (arg("from") ?? "merchant") as LocalRole;
  const to = (arg("to") ?? "customer_a") as LocalRole;
  const sol = arg("sol");
  if (!sol) throw new Error("--sol is required, e.g. --sol 0.12");

  const payer = loadLocalKeypair(from);
  const recipient = loadLocalKeypair(to);
  const conn = connection();
  const lamports = solToLamports(sol);

  const before = await conn.getBalance(payer.publicKey);
  if (BigInt(before) < lamports + 5_000n) {
    throw new Error(`payer has ${before} lamports, needs ${lamports + 5_000n} including the fee`);
  }

  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: recipient.publicKey, lamports: Number(lamports) }),
  );
  const signature = await withRetry("topup", () =>
    sendAndConfirmTransaction(conn, tx, [payer], { commitment: "confirmed", maxRetries: 5 }),
  );
  const after = {
    payer: await conn.getBalance(payer.publicKey),
    recipient: await conn.getBalance(recipient.publicKey),
  };

  // Written so the provenance of every lamport stays auditable.
  writeJson(join(EVIDENCE_DIR, "phase3-2-topup.json"), {
    generatedAt: new Date().toISOString(),
    note: "Devnet-only SOL moved between local harness wallets because the RPC faucet is closed. No monetary value.",
    from,
    to,
    sol,
    lamports: lamports.toString(),
    signature,
    explorer: explorerUrlFor("devnet", signature),
    balancesAfterLamports: after,
  });

  console.log(`${from} -> ${to} ${sol} SOL`);
  console.log(`signature ${signature}`);
  console.log(`explorer  ${explorerUrlFor("devnet", signature)}`);
  console.log(`balances  payer ${after.payer}, recipient ${after.recipient} lamports`);
}

await main();
