/**
 * Fund the local Devnet wallets from one Devnet-only source wallet.
 *
 * Why not a faucet: see docs/SOURCE_REGISTRY.md § Devnet funding. The RPC
 * airdrop is closed (HTTP 410) and the web faucet requires a Cloudflare
 * Turnstile token. Devnet SOL therefore comes from an existing Elastic Banana
 * Devnet-only wallet, and the transfer is recorded as evidence so the provenance
 * of every lamport is auditable.
 */

import { SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import type { Keypair } from "@solana/web3.js";
import { join } from "node:path";
import {
  ALL_ROLES,
  EVIDENCE_DIR,
  connection,
  explorerUrlFor,
  jsonReplacer,
  loadLocalKeypair,
  loadPemSigner,
  solToLamports,
  withRetry,
  writeJson,
} from "./lib.ts";
import type { LocalRole } from "./lib.ts";

const ALLOCATION_SOL: Record<LocalRole, string> = {
  merchant: "0.020000000",
  customer_a: "0.015000000",
  customer_b: "0.010000000",
  customer_c: "0.200000000",
  issuer: "0.015000000",
};

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  const pemPath = arg("from-pem");
  const expected = arg("expect");
  if (!pemPath || !expected) {
    console.error(
      "usage: npm run devnet:fund -- --from-pem <devnet-signer.pem.json> --expect <pubkey>\n" +
        "The source wallet must be Devnet-only. Devnet SOL has no monetary value.",
    );
    process.exitCode = 2;
    return;
  }

  const funder: Keypair = loadPemSigner(pemPath, expected);
  const conn = connection();
  const funderBalance = BigInt(await withRetry("getBalance(funder)", () => conn.getBalance(funder.publicKey)));

  const targets = ALL_ROLES.map((role) => ({
    role,
    keypair: loadLocalKeypair(role),
    lamports: solToLamports(ALLOCATION_SOL[role]),
  }));

  const balances = new Map<LocalRole, bigint>();
  for (const target of targets) {
    const balance = BigInt(
      await withRetry(`getBalance(${target.role})`, () => conn.getBalance(target.keypair.publicKey)),
    );
    balances.set(target.role, balance);
  }

  const needed = targets
    .filter((target) => (balances.get(target.role) ?? 0n) < target.lamports)
    .reduce((sum, target) => sum + (target.lamports - (balances.get(target.role) ?? 0n)), 0n);

  console.log(`funder      ${funder.publicKey.toBase58()}  ${funderBalance} lamports`);
  for (const target of targets) {
    console.log(
      `  ${target.role.padEnd(11)} ${target.keypair.publicKey.toBase58()}  ${balances.get(target.role)} lamports`,
    );
  }
  if (needed === 0n) {
    console.log("all wallets already funded; nothing to do");
    return;
  }
  if (needed + 500_000n > funderBalance) {
    throw new Error(`funder balance ${funderBalance} cannot cover ${needed} lamports`);
  }

  // One transaction, one fee, one auditable signature.
  const tx = new Transaction();
  for (const target of targets) {
    const current = balances.get(target.role) ?? 0n;
    if (current >= target.lamports) continue;
    tx.add(
      SystemProgram.transfer({
        fromPubkey: funder.publicKey,
        toPubkey: target.keypair.publicKey,
        lamports: Number(target.lamports - current),
      }),
    );
  }

  const signature = await withRetry("funding transfer", () =>
    sendAndConfirmTransaction(conn, tx, [funder], { commitment: "confirmed", maxRetries: 5 }),
  );

  const post = [];
  for (const target of targets) {
    const balance = BigInt(
      await withRetry(`getBalance(${target.role})`, () => conn.getBalance(target.keypair.publicKey)),
    );
    post.push({ role: target.role, publicKey: target.keypair.publicKey.toBase58(), lamports: balance });
  }

  const record = {
    purpose: "Phase 0 Devnet funding",
    network: "devnet",
    note:
      "Devnet SOL has no monetary value. Sourced from an existing Elastic Banana Devnet-only wallet because the RPC airdrop is closed and the web faucet requires a human captcha.",
    createdAt: new Date().toISOString(),
    sourceWallet: funder.publicKey.toBase58(),
    sourceBalanceBeforeLamports: funderBalance,
    totalLamportsSent: needed,
    signature,
    explorerUrl: explorerUrlFor("devnet", signature),
    wallets: post,
  };
  writeJson(join(EVIDENCE_DIR, "funding.json"), record);
  console.log(`funding signature: ${signature}`);
  console.log(`explorer: ${record.explorerUrl}`);
  console.log(JSON.stringify(record.wallets, jsonReplacer, 2));
}

await main();
