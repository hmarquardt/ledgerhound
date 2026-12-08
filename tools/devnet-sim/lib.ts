/**
 * Shared helpers for the Devnet experiment harness.
 *
 * LOCAL TOOLING ONLY. Nothing here is imported by the Worker, and no key ever
 * leaves this machine.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createPrivateKey } from "node:crypto";
import { join } from "node:path";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import type { Network, WalletRole } from "../../src/core/types.ts";
import { createRpcClient } from "../../src/core/solana.ts";

export { explorerUrl as explorerUrlFor, solscanUrl as solscanUrlFor } from "../../src/core/solana.ts";

export const DEVNET_ENDPOINT = process.env.LEDGERHOUND_RPC_URL ?? "https://api.devnet.solana.com";
export const NETWORK: Network = "devnet";

export const WALLET_DIR = join(process.cwd(), ".wallets");
export const EVIDENCE_DIR = join(process.cwd(), "evidence", "phase0");

export type LocalRole = WalletRole | "issuer";

export const ALL_ROLES: readonly LocalRole[] = [
  "merchant",
  "customer_a",
  "customer_b",
  "customer_c",
  "issuer",
];

export function ensureDir(path: string, mode: number): void {
  if (!existsSync(path)) mkdirSync(path, { recursive: true, mode });
  chmodSync(path, mode);
}

export function walletPath(role: LocalRole): string {
  return join(WALLET_DIR, `${role}.json`);
}

export function loadLocalKeypair(role: LocalRole): Keypair {
  const path = walletPath(role);
  if (!existsSync(path)) {
    throw new Error(`missing devnet key for ${role}; run: npm run wallets:init`);
  }
  const raw = JSON.parse(readFileSync(path, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

/**
 * Load an Ed25519 PKCS#8 PEM signer (devnet-only keys, e.g. an existing
 * Elastic Banana Devnet wallet) and refuse to proceed unless the derived public
 * key matches the expected value.
 *
 * Accepts either a plain `.pem` file or a JSON container with a
 * `privateKeyPem` field, because that is how such keys are stored locally.
 */
export function loadPemSigner(pemPath: string, expectedPublicKey: string): Keypair {
  const fileContents = readFileSync(pemPath, "utf8");
  let pem = fileContents;
  if (fileContents.trimStart().startsWith("{")) {
    const parsed = JSON.parse(fileContents) as { privateKeyPem?: string };
    if (!parsed.privateKeyPem) throw new Error(`${pemPath} has no privateKeyPem field`);
    pem = parsed.privateKeyPem;
  }
  const key = createPrivateKey(pem);
  const der = key.export({ format: "der", type: "pkcs8" }) as Buffer;
  // Ed25519 PKCS#8: the final 32 bytes are the raw seed.
  const seed = der.subarray(der.length - 32);
  const keypair = Keypair.fromSeed(seed);
  if (keypair.publicKey.toBase58() !== expectedPublicKey) {
    throw new Error(
      `derived ${keypair.publicKey.toBase58()} does not match expected ${expectedPublicKey}`,
    );
  }
  return keypair;
}

export function connection(): Connection {
  return new Connection(DEVNET_ENDPOINT, { commitment: "confirmed" });
}

export function rpc() {
  return createRpcClient({ endpoint: DEVNET_ENDPOINT, timeoutMs: 25_000 });
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Public Devnet RPC is rate limited; every call is paced and retried. */
export async function withRetry<T>(
  label: string,
  fn: () => Promise<T>,
  attempts = 6,
): Promise<T> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      const retriable = /429|Too Many Requests|timed out|ECONNRESET|502|503|504/.test(message);
      if (!retriable || attempt === attempts) break;
      const backoff = 1_500 * attempt;
      console.warn(`  retry ${attempt}/${attempts} for ${label}: ${message} (sleep ${backoff}ms)`);
      await sleep(backoff);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function writeJson(path: string, value: unknown): void {
  ensureDir(EVIDENCE_DIR, 0o755);
  writeFileSync(path, `${JSON.stringify(value, jsonReplacer, 2)}\n`);
}

/** Raw RPC payloads are stored verbatim (no bigint in them) for audit. */
export function writeJsonRaw(path: string, value: unknown): void {
  ensureDir(join(EVIDENCE_DIR, "raw"), 0o755);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** bigint serialises as a decimal string: no precision is lost in JSON. */
export function jsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

export interface TransferRequest {
  readonly from: Keypair;
  readonly to: PublicKey;
  readonly lamports: bigint;
}

export async function transferSol(request: TransferRequest): Promise<string> {
  const conn = connection();
  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: request.from.publicKey,
      toPubkey: request.to,
      lamports: Number(request.lamports),
    }),
  );
  return withRetry("transferSol", () =>
    sendAndConfirmTransaction(conn, tx, [request.from], {
      commitment: "confirmed",
      maxRetries: 5,
    }),
  );
}

export function solToLamports(sol: string): bigint {
  const [whole, fraction = ""] = sol.split(".");
  if (fraction.length > 9) throw new Error("SOL precision limit is 9 decimals");
  return BigInt(whole + fraction.padEnd(9, "0"));
}

export function lamportsToSolString(lamports: bigint): string {
  const digits = lamports.toString().padStart(10, "0");
  return `${digits.slice(0, digits.length - 9)}.${digits.slice(digits.length - 9)}`;
}

export const ONE_SOL = BigInt(LAMPORTS_PER_SOL);
