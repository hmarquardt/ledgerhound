/**
 * Devnet-only wallet manager.
 *
 * SCOPE: local development tooling. Not part of the deployed application, not
 * reachable over HTTP, and never imported by the Worker.
 *
 * Secrets handling:
 *   - keys live in `.wallets/` which is git-ignored;
 *   - the directory is created 0700 and each key file 0600;
 *   - only public keys are ever printed.
 */

import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { ALL_ROLES, WALLET_DIR, ensureDir, loadLocalKeypair, walletPath } from "./lib.ts";
import type { LocalRole } from "./lib.ts";

function initWallets(force: boolean): Array<{ role: LocalRole; publicKey: string }> {
  ensureDir(WALLET_DIR, 0o700);
  return ALL_ROLES.map((role) => {
    const path = walletPath(role);
    if (!existsSync(path) || force) {
      const keypair = Keypair.generate();
      writeFileSync(path, JSON.stringify(Array.from(keypair.secretKey)), { mode: 0o600 });
      chmodSync(path, 0o600);
    }
    return { role, publicKey: loadLocalKeypair(role).publicKey.toBase58() };
  });
}

function main(): void {
  const command = process.argv[2] ?? "show";
  if (command === "init") {
    const wallets = initWallets(process.argv.includes("--force"));
    console.log("Devnet wallets ready (keys stay in .wallets/, never printed):");
    for (const wallet of wallets) console.log(`  ${wallet.role.padEnd(11)} ${wallet.publicKey}`);
    return;
  }
  if (command === "show") {
    for (const role of ALL_ROLES) {
      console.log(`${role.padEnd(11)} ${loadLocalKeypair(role).publicKey.toBase58()}`);
    }
    return;
  }
  console.error(`unknown command: ${command}`);
  process.exitCode = 2;
}

main();
