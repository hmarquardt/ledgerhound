/**
 * Sends a Mainnet demonstration payment from the dedicated payer wallet.
 *
 * WHY IT LIVES OUTSIDE `src/`: the hosted application must never be able to sign. This is an
 * operator tool, run by hand, with key material that exists only in
 * `~/.config/elasticbanana/mainnet/` (mode 0600, outside this repository). It is not imported by
 * anything the Worker bundles.
 *
 * The RPC endpoint comes from `MAINNET_RPC_URL` in the environment at run time, so the Helius key is
 * never written to a file here, and the tool refuses to run if the endpoint is not Mainnet.
 *
 *   MAINNET_RPC_URL=... node tools/mainnet-demo/pay-mainnet.ts --usdc 10.00 --memo "INV-M-1001" \
 *     [--reference <invoice reference>] [--no-reference] [--tag scenario1]
 *   MAINNET_RPC_URL=... node tools/mainnet-demo/pay-mainnet.ts --sol 0.05 --no-reference
 */

import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
  Connection,
} from "@solana/web3.js";
import { Keypair } from "@solana/web3.js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { parseDecimal } from "../../src/core/money.ts";
import { explorerUrl } from "../../src/core/solana.ts";

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDC_DECIMALS = 6;
const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const WALLET_DIR = join(homedir(), ".config/elasticbanana/mainnet");
const EVIDENCE = join(process.cwd(), "evidence", "phase4-mainnet");

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
const flag = (name: string): boolean => process.argv.includes(`--${name}`);

function keypair(file: string): Keypair {
  const bytes = new Uint8Array(JSON.parse(readFileSync(join(WALLET_DIR, file), "utf8")) as number[]);
  return Keypair.fromSecretKey(bytes);
}

async function main(): Promise<void> {
  const rpcUrl = process.env.MAINNET_RPC_URL;
  if (!rpcUrl) throw new Error("MAINNET_RPC_URL is required (owner-held; never written to a file here)");
  if (!rpcUrl.includes("mainnet")) throw new Error("refusing to run: MAINNET_RPC_URL does not look like a Mainnet endpoint");

  const conn = new Connection(rpcUrl, "confirmed");
  const genesis = await conn.getGenesisHash();
  if (genesis !== MAINNET_GENESIS) throw new Error(`refusing to run: genesis ${genesis} is not Mainnet`);
  console.log(`network   mainnet-beta (genesis ${genesis.slice(0, 8)}…)`);

  const usdcUi = arg("usdc");
  const solUi = arg("sol");
  if (!usdcUi && !solUi) throw new Error("--usdc <amount> or --sol <amount> is required");

  const payer = keypair("payer-demo.json");
  const merchantAddress = arg("merchant") ?? "Ek5fPTgzhuHwYRYqkcxGBDa7HhYsBMVBwzqozbZVQPDC";
  const merchant = new PublicKey(merchantAddress);
  const reference = flag("no-reference") ? null : arg("reference") ?? null;
  const memo = arg("memo") ?? null;
  const tag = arg("tag") ?? "manual";

  const tx = new Transaction();
  let record: Record<string, unknown>;

  if (usdcUi) {
    const mint = new PublicKey(USDC_MINT);
    const amount = parseDecimal(usdcUi, USDC_DECIMALS);
    const source = getAssociatedTokenAddressSync(mint, payer.publicKey);
    const destination = getAssociatedTokenAddressSync(mint, merchant);
    tx.add(createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, destination, merchant, mint));
    if (memo) tx.add(new TransactionInstruction({ keys: [], programId: MEMO_PROGRAM, data: Buffer.from(memo, "utf8") }));
    const transfer = createTransferCheckedInstruction(source, mint, destination, payer.publicKey, amount, USDC_DECIMALS);
    if (reference) transfer.keys.push({ pubkey: new PublicKey(reference), isSigner: false, isWritable: false });
    tx.add(transfer);
    record = { scenario: tag, asset: `spl:${USDC_MINT}`, amountUi: usdcUi, amountMinor: amount.toString(), reference, memo };
  } else {
    const lamports = parseDecimal(solUi as string, 9);
    const transfer = SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: merchant, lamports: Number(lamports) });
    if (reference) transfer.keys.push({ pubkey: new PublicKey(reference), isSigner: false, isWritable: false });
    if (memo) tx.add(new TransactionInstruction({ keys: [], programId: MEMO_PROGRAM, data: Buffer.from(memo, "utf8") }));
    tx.add(transfer);
    record = { scenario: tag, asset: "native:SOL", amountUi: solUi, lamports: lamports.toString(), reference, memo };
  }

  const signature = await sendAndConfirmTransaction(conn, tx, [payer], { commitment: "finalized", maxRetries: 5 });
  const explorer = explorerUrl("mainnet-beta", signature);
  const payload = {
    ...record,
    signature,
    explorer,
    from: payer.publicKey.toBase58(),
    to: merchantAddress,
    sentAt: new Date().toISOString(),
    genesis,
  };
  mkdirSync(EVIDENCE, { recursive: true });
  writeFileSync(join(EVIDENCE, `payment-${tag}-${signature.slice(0, 8)}.json`), `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`signature ${signature}`);
  console.log(`explorer  ${explorer}`);
  console.log(`evidence  evidence/phase4-mainnet/payment-${tag}-${signature.slice(0, 8)}.json`);
}

await main();
