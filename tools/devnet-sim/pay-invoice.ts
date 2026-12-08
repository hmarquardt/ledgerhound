/**
 * Sends a genuine Devnet payment against an invoice created by the application.
 *
 * The reference is derived with the same function the Worker uses, so the payer and
 * the merchant agree on the Solana Pay reference without any shared database.
 *
 * Usage:
 *   node tools/devnet-sim/pay-invoice.ts --invoice INV-2026-0001 --amount 400.00 \
 *        --asset spl --from customer_a [--no-reference] [--memo "..."] [--tag label]
 *   node tools/devnet-sim/pay-invoice.ts --invoice INV-2026-0002 --usd 5.00 \
 *        --asset sol --from customer_c
 */

import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { CoinGeckoClient } from "../../src/core/coingecko.ts";
import { mulDiv, parseDecimal } from "../../src/core/money.ts";
import { deriveInvoiceReference } from "../../src/core/refs.ts";
import { loadRegistry } from "./assets.ts";
import {
  EVIDENCE_DIR,
  connection,
  explorerUrlFor,
  loadLocalKeypair,
  readJson,
  sleep,
  withRetry,
  writeJson,
} from "./lib.ts";

const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const LEDGER = join(EVIDENCE_DIR, "phase1-payments.json");
const MERCHANT_ID = "merchant-elastic-banana-demo";
const NETWORK = "devnet";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function memoInstruction(memo: string): TransactionInstruction {
  return new TransactionInstruction({ keys: [], programId: MEMO_PROGRAM, data: Buffer.from(memo, "utf8") });
}

async function main(): Promise<void> {
  const invoiceNumber = arg("invoice");
  const amountUi = arg("amount");
  const usdTarget = arg("usd");
  const asset = arg("asset") ?? "spl";
  const payerRole = (arg("from") ?? "customer_a") as "customer_a" | "customer_b" | "customer_c";
  const tag = arg("tag") ?? "manual";
  const noReference = flag("no-reference");
  const memoOverride = arg("memo");
  const merchantAddress = arg("merchant") ?? "2M7jpeCj4jhuZBfoycTy1zda5BAKK463KSApGYbJpY3t";

  if (!invoiceNumber) throw new Error("--invoice is required");
  if (!amountUi && !usdTarget) throw new Error("--amount or --usd is required");

  const registry = loadRegistry();
  if (!registry) throw new Error("run `npm run devnet:assets` first");
  const testUsd = registry.mints.find((mint) => mint.assetKey === "test-usdc");
  const unsupported = registry.mints.find((mint) => mint.assetKey === "unsupported");
  if (!testUsd || !unsupported) throw new Error("asset registry is missing mints");

  const reference = await deriveInvoiceReference({ network: NETWORK, merchantId: MERCHANT_ID, invoiceNumber });
  const merchant = new PublicKey(merchantAddress);
  const payer = loadLocalKeypair(payerRole);
  const conn = connection();

  let record: Record<string, unknown>;

  if (asset === "sol") {
    const apiKey = process.env.COINGECKO_API_KEY;
    if (!apiKey) throw new Error("COINGECKO_API_KEY is required to size a SOL payment");
    const client = new CoinGeckoClient({ apiKey });
    const now = Math.floor(Date.now() / 1000);
    const chart = await client.marketChartRange("solana", now - 3_600, now);
    const last = chart.series.samples[chart.series.samples.length - 1];
    if (!last) throw new Error("no SOL price samples");
    // --usd is already a USD amount: 6 decimals are micro-USD, so it needs no further
    // scaling. --amount is dollars-and-cents, so 2 decimals scaled by 10,000 gives
    // micro-USD. Getting this wrong is how a 5-dollar invoice becomes a 83,000 SOL
    // transfer, so both branches are explicit.
    const targetMicros = usdTarget
      ? parseDecimal(usdTarget, 6)
      : parseDecimal(amountUi as string, 2) * 10_000n;
    const lamports = mulDiv(targetMicros, 1_000_000_000n, last.priceUsdMicros).rounded;

    const transfer = SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: merchant, lamports: Number(lamports) });
    const tx = new Transaction();
    if (!noReference) {
      transfer.keys.push({ pubkey: new PublicKey(reference), isSigner: false, isWritable: false });
      tx.add(memoInstruction(`${invoiceNumber} ${tag}`));
    }
    tx.add(transfer);
    const signature = await withRetry("pay-invoice-sol", () =>
      sendAndConfirmTransaction(conn, tx, [payer], { commitment: "confirmed", maxRetries: 5 }),
    );
    record = {
      invoiceNumber, asset: "native:SOL", reference: noReference ? null : reference, signature,
      amountMinor: lamports.toString(), priceUsdMicros: last.priceUsdMicros.toString(), tag,
      explorerUrl: explorerUrlFor("devnet", signature), sentAt: new Date().toISOString(),
    };
  } else {
    const mintInfo = asset === "unsupported" ? unsupported : testUsd;
    const mint = new PublicKey(mintInfo.address);
    const source = getAssociatedTokenAddressSync(mint, payer.publicKey);
    const destination = getAssociatedTokenAddressSync(mint, merchant);
    const amountMinor = parseDecimal(amountUi as string, mintInfo.decimals);

    const transfer = createTransferCheckedInstruction(source, mint, destination, payer.publicKey, amountMinor, mintInfo.decimals);
    if (!noReference) {
      transfer.keys.push({ pubkey: new PublicKey(reference), isSigner: false, isWritable: false });
    }
    const tx = new Transaction();
    const memo = memoOverride ?? (noReference ? null : `${invoiceNumber} ${tag}`);
    if (memo) tx.add(memoInstruction(memo));
    tx.add(
      createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, destination, merchant, mint),
      transfer,
    );
    const signature = await withRetry("pay-invoice-spl", () =>
      sendAndConfirmTransaction(conn, tx, [payer], { commitment: "confirmed", maxRetries: 5 }),
    );
    record = {
      invoiceNumber, asset: mintInfo.address, reference: noReference ? null : reference, signature,
      amountMinor: amountMinor.toString(), mintDecimals: mintInfo.decimals, tag, memo,
      explorerUrl: explorerUrlFor("devnet", signature), sentAt: new Date().toISOString(),
    };
  }

  const ledger = existsSync(LEDGER) ? readJson<Array<Record<string, unknown>>>(LEDGER) : [];
  ledger.push(record);
  writeJson(LEDGER, ledger);
  console.log(JSON.stringify(record, null, 2));
  await sleep(1500);
}

await main();
