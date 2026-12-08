/**
 * Asset acquisition for the Phase 0 Devnet experiment.
 *
 * Two categories are deliberately kept apart:
 *
 *   1. GENUINE                      Circle-issued Devnet USDC, mint
 *      4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU (6 decimals). Its mint
 *      authority is a 2-of-3 SPL multisig, so LedgerHound can never mint it.
 *      Acquisition requires https://faucet.circle.com, which is reCAPTCHA-gated
 *      and therefore needs a human.
 *
 *   2. SELF-ISSUED TEST TOKEN       A 6-decimal SPL mint created by the `issuer`
 *      wallet, used to exercise the exact same code path when no Devnet USDC is
 *      available. It is never called USDC in any artefact; its identity is a
 *      distinct mint address.
 *
 * Both are Devnet-only and have no monetary value.
 */

import {
  createMint,
  getAccount,
  getMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { EVIDENCE_DIR, connection, loadLocalKeypair, readJson, withRetry, writeJson } from "./lib.ts";

export const CIRCLE_DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

export interface MintRecord {
  readonly assetKey: "test-usdc" | "unsupported";
  readonly address: string;
  readonly decimals: number;
  readonly mintAuthority: string | null;
  readonly supply: string;
  readonly purpose: string;
  readonly genuineUsdc: false;
}

export interface AssetRegistry {
  readonly network: "devnet";
  readonly createdAt: string;
  readonly disclaimer: string;
  readonly mints: readonly MintRecord[];
  readonly distributions: readonly {
    readonly assetKey: string;
    readonly mint: string;
    readonly to: string;
    readonly tokenAccount: string;
    readonly amountMinor: string;
    readonly signature: string;
  }[];
}

export const REGISTRY_PATH = join(EVIDENCE_DIR, "assets.json");

export function loadRegistry(): AssetRegistry | null {
  return existsSync(REGISTRY_PATH) ? readJson<AssetRegistry>(REGISTRY_PATH) : null;
}

async function createMintIfNeeded(
  assetKey: "test-usdc" | "unsupported",
  decimals: number,
  purpose: string,
): Promise<MintRecord> {
  const conn = connection();
  const issuer = loadLocalKeypair("issuer");
  const existing = loadRegistry()?.mints.find((mint) => mint.assetKey === assetKey);
  if (existing) {
    const info = await withRetry(`getMint(${assetKey})`, () =>
      getMint(conn, new PublicKey(existing.address)),
    );
    return { ...existing, supply: info.supply.toString() };
  }

  const mintSigner = Keypair.generate();
  const address = await withRetry(`createMint(${assetKey})`, () =>
    createMint(conn, issuer, issuer.publicKey, null, decimals, mintSigner),
  );
  const info = await withRetry(`getMint(${assetKey})`, () => getMint(conn, address));
  console.log(`  created ${assetKey} mint: ${address.toBase58()} (decimals ${decimals})`);
  return {
    assetKey,
    address: address.toBase58(),
    decimals: info.decimals,
    mintAuthority: info.mintAuthority?.toBase58() ?? null,
    supply: info.supply.toString(),
    purpose,
    genuineUsdc: false,
  };
}

async function distribute(
  mint: PublicKey,
  decimals: number,
  recipientRole: "customer_a" | "customer_b",
  uiAmount: string,
): Promise<AssetRegistry["distributions"][number]> {
  const conn = connection();
  const issuer = loadLocalKeypair("issuer");
  const recipient = loadLocalKeypair(recipientRole);
  const ata = await withRetry(`ata(${recipientRole})`, () =>
    getOrCreateAssociatedTokenAccount(conn, issuer, mint, recipient.publicKey),
  );
  const [whole, fraction = ""] = uiAmount.split(".");
  const amount = BigInt(whole + fraction.padEnd(decimals, "0"));
  const signature = await withRetry(`mintTo(${recipientRole})`, () =>
    mintTo(conn, issuer, mint, ata.address, issuer, amount),
  );
  return {
    assetKey: mint.toBase58(),
    mint: mint.toBase58(),
    to: recipient.publicKey.toBase58(),
    tokenAccount: ata.address.toBase58(),
    amountMinor: amount.toString(),
    signature,
  };
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? "init";

  // topup <role> <uiAmount>: mint more of the test token for the Devnet demo.
  // Devnet only, no monetary value, mint authority is the local issuer wallet.
  if (command === "topup") {
    const role = (process.argv[3] ?? "customer_a") as "customer_a" | "customer_b";
    const uiAmount = process.argv[4] ?? "1000.00";
    const assetKey = (process.argv[5] ?? "test-usdc") as "test-usdc" | "unsupported";
    const registry = loadRegistry();
    const mint = registry?.mints.find((entry) => entry.assetKey === assetKey);
    if (!mint) throw new Error("run `npm run devnet:assets` first");
    const entry = await distribute(new PublicKey(mint.address), mint.decimals, role, uiAmount);
    const previous = loadRegistry();
    writeJson(REGISTRY_PATH, {
      ...(previous as AssetRegistry),
      distributions: [...(previous?.distributions ?? []), entry],
    });
    console.log(`minted ${uiAmount} ${assetKey} to ${role}: ${entry.signature}`);
    return;
  }

  if (command === "show") {
    const registry = loadRegistry();
    console.log(registry ? JSON.stringify(registry, null, 2) : "no asset registry yet");
    return;
  }

  console.log("Phase 0 asset setup on Devnet (no monetary value)");
  const testUsdc = await createMintIfNeeded(
    "test-usdc",
    6,
    "Self-issued 6-decimal test token used in place of Devnet USDC while the Circle faucet is captcha-gated. Not USDC.",
  );
  const unsupported = await createMintIfNeeded(
    "unsupported",
    9,
    "Deliberately unsupported mint used to prove the engine rejects assets outside the merchant allow-list.",
  );

  const previous = loadRegistry();
  const already = (mint: string, to: string) =>
    previous?.distributions.some((entry) => entry.mint === mint && entry.to === to) ?? false;
  const added: AssetRegistry["distributions"][number][] = [];

  const plan = [
    { mint: testUsdc, decimals: 6, role: "customer_a" as const, uiAmount: "1300.00" },
    { mint: testUsdc, decimals: 6, role: "customer_b" as const, uiAmount: "400.00" },
    { mint: unsupported, decimals: 9, role: "customer_b" as const, uiAmount: "1.000000000" },
  ];

  for (const item of plan) {
    const recipient = loadLocalKeypair(item.role).publicKey.toBase58();
    if (already(item.mint.address, recipient)) continue;
    const entry = await distribute(new PublicKey(item.mint.address), item.decimals, item.role, item.uiAmount);
    added.push(entry);
    console.log(`  minted ${item.uiAmount} of ${item.mint.assetKey} to ${item.role}: ${entry.signature}`);
  }

  writeJson(REGISTRY_PATH, {
    network: "devnet",
    createdAt: new Date().toISOString(),
    disclaimer:
      "Devnet assets have no monetary value. `test-usdc` is a self-issued test token and is NOT Circle USDC.",
    mints: [testUsdc, unsupported],
    distributions: [...(previous?.distributions ?? []), ...added],
  } satisfies AssetRegistry);

  const conn = connection();
  const circle = await withRetry("getMint(circle-usdc)", () =>
    getMint(conn, new PublicKey(CIRCLE_DEVNET_USDC_MINT)),
  );
  console.log(
    `\nCircle Devnet USDC ${CIRCLE_DEVNET_USDC_MINT} verified on chain: decimals=${circle.decimals}, mintAuthority=${circle.mintAuthority?.toBase58() ?? "none"}`,
  );
  for (const role of ["merchant", "customer_a", "customer_b", "customer_c"] as const) {
    const owner = loadLocalKeypair(role).publicKey;
    const ata = await withRetry(`usdc-ata(${role})`, () =>
      getOrCreateAssociatedTokenAccount(
        conn,
        loadLocalKeypair("issuer"),
        new PublicKey(CIRCLE_DEVNET_USDC_MINT),
        owner,
        true,
      ),
    );
    const account = await withRetry(`usdc-balance(${role})`, () => getAccount(conn, ata.address));
    console.log(`  ${role.padEnd(11)} Devnet USDC: ${account.amount} base units (${ata.address.toBase58()})`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
