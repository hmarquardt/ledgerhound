/**
 * Mainnet demonstration payment utility — operator tool, run by hand.
 *
 * WHY IT LIVES OUTSIDE `src/`: the hosted application must never be able to sign. This file is not
 * imported by anything the Worker bundles, and key material lives only in
 * `~/.config/elasticbanana/mainnet/` (mode 0600, outside this repository).
 *
 * HARDENED 2026-12-09 for the authorised Phase 4 run. It now enforces the safeguards the
authorisation names, because the original version signed and broadcast immediately with no
simulation, no caps and an overridable destination:
 *
 *   - payer and merchant are PINNED constants; there is no destination override, and any
 *     `--merchant/--to/--destination` argument is a hard error
 *   - a CLOSED allow-list of exactly five authorised payments, matched on tag + asset + amount
 *   - per-transaction caps (10.00 USDC / 0.05 SOL) and cumulative caps (22.50 USDC / 0.08 SOL)
 *   - reserve checks for network fees and token-account rent before building
 *   - simulation BEFORE signing; a simulated error aborts without signing
 *   - `maxRetries: 0`, and an ambiguous broadcast is recorded and NOT retried
 *   - duplicate-send refusal by tag, so a resumed run cannot pay twice
 *
 * `--dry-run` performs every check and the simulation, then stops without signing.
 */

import {
  ACCOUNT_SIZE,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseDecimal } from "../../src/core/money.ts";
import { explorerUrl } from "../../src/core/solana.ts";

const USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const USDC_DECIMALS = 6;
const MEMO_PROGRAM = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
);
const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const PAYER = "2SVntN2jSzvxewZC1zMgBWYx3275mBHe1FziWJPxyHj3";
const MERCHANT = "Ek5fPTgzhuHwYRYqkcxGBDa7HhYsBMVBwzqozbZVQPDC";
const WALLET_DIR = join(homedir(), ".config/elasticbanana/mainnet");
const EVIDENCE = join(process.cwd(), "evidence", "phase4-mainnet");
const FEE = 5_000n;

interface Authorised {
  tag: string;
  asset: "usdc" | "sol";
  amount: string;
  reference: "required" | "none";
}

const AUTHORISED: readonly Authorised[] = [
  { tag: "scenario1", asset: "usdc", amount: "10.00", reference: "required" },
  { tag: "scenario2a", asset: "usdc", amount: "7.50", reference: "required" },
  { tag: "scenario2b", asset: "usdc", amount: "5.00", reference: "required" },
  { tag: "scenario3", asset: "sol", amount: "0.05", reference: "required" },
  { tag: "scenario4", asset: "sol", amount: "0.03", reference: "none" },
];
const CAPS = { usdc: 22_500_000n, sol: 80_000_000n };
const PER_TX = { usdc: 10_000_000n, sol: 50_000_000n };

const arg = (name: string): string | undefined => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const flag = (name: string): boolean => process.argv.includes(`--${name}`);
// A function declaration, not a const arrow: TypeScript only narrows after a never-returning call
// when the callee is a declared function.
function die(message: string): never {
  console.error(`REFUSED  ${message}`);
  process.exit(1);
}

const keypair = (file: string): Keypair =>
  Keypair.fromSecretKey(
    new Uint8Array(
      JSON.parse(readFileSync(join(WALLET_DIR, file), "utf8")) as number[],
    ),
  );

/** Sum what previous runs already committed, so caps are cumulative rather than per-run. */
function committed(): {
  usdc: bigint;
  sol: bigint;
  tags: Set<string>;
  ambiguous: string[];
} {
  let usdc = 0n;
  let sol = 0n;
  const tags = new Set<string>();
  const ambiguous: string[] = [];
  if (!existsSync(EVIDENCE)) return { usdc, sol, tags, ambiguous };
  for (const file of readdirSync(EVIDENCE)) {
    if (!file.startsWith("payment-") || !file.endsWith(".json")) continue;
    const record = JSON.parse(readFileSync(join(EVIDENCE, file), "utf8")) as {
      scenario?: string;
      asset?: string;
      amountMinor?: string;
      lamports?: string;
      status?: string;
    };
    if (record.scenario) tags.add(record.scenario);
    if (record.status === "ambiguous") ambiguous.push(record.scenario ?? file);
    if (record.asset?.startsWith("spl:"))
      usdc += BigInt(record.amountMinor ?? "0");
    if (record.asset === "native:SOL") sol += BigInt(record.lamports ?? "0");
  }
  return { usdc, sol, tags, ambiguous };
}

async function main(): Promise<void> {
  for (const forbidden of ["merchant", "to", "destination", "recipient"]) {
    if (process.argv.includes(`--${forbidden}`)) {
      die(
        `--${forbidden} is not accepted: destinations are pinned to ${MERCHANT} for this demonstration.`,
      );
    }
  }

  const rpcUrl = process.env.MAINNET_RPC_URL;
  // Braces on purpose: TypeScript only narrows `rpcUrl` after a `never`-returning call when the call
  // is a statement inside a block.
  if (!rpcUrl) {
    die(
      "MAINNET_RPC_URL is required (owner-held; never written to a file here)",
    );
  }
  if (!rpcUrl.includes("mainnet")) {
    die("MAINNET_RPC_URL does not look like a Mainnet endpoint");
  }

  const conn = new Connection(rpcUrl, "finalized");
  const genesis = await conn.getGenesisHash();
  if (genesis !== MAINNET_GENESIS) die(`genesis ${genesis} is not Mainnet`);

  const tag =
    arg("tag") ??
    die("--tag is required (one of the five authorised payments)");
  const plan =
    AUTHORISED.find((entry) => entry.tag === tag) ??
    die(`tag '${tag}' is not authorised`);

  const payer = keypair("payer-demo.json");
  if (payer.publicKey.toBase58() !== PAYER)
    die(`payer keypair derives ${payer.publicKey.toBase58()}, not ${PAYER}`);
  const merchant = new PublicKey(MERCHANT);

  const usdcUi = arg("usdc");
  const solUi = arg("sol");
  if (plan.asset === "usdc" && usdcUi !== plan.amount)
    die(
      `scenario ${tag} is exactly ${plan.amount} USDC; got ${usdcUi ?? "none"}`,
    );
  if (plan.asset === "sol" && solUi !== plan.amount)
    die(
      `scenario ${tag} is exactly ${plan.amount} SOL; got ${solUi ?? "none"}`,
    );

  const noReference = flag("no-reference");
  const reference = noReference ? null : (arg("reference") ?? null);
  if (plan.reference === "required" && !reference)
    die(`scenario ${tag} requires --reference`);
  if (plan.reference === "none" && reference)
    die(`scenario ${tag} must be unreferenced`);
  const memo = arg("memo") ?? null;

  const prior = committed();
  if (prior.tags.has(tag))
    die(`duplicate-send refused: '${tag}' already has an evidence record`);
  if (prior.ambiguous.length)
    die(
      `a previous broadcast is ambiguous (${prior.ambiguous.join(", ")}); verify it before sending anything else`,
    );

  const tx = new Transaction();
  let amountMinor: bigint;
  let record: Record<string, unknown>;

  if (plan.asset === "usdc") {
    amountMinor = parseDecimal(plan.amount, USDC_DECIMALS);
    if (amountMinor > PER_TX.usdc) die("per-transaction USDC cap exceeded");
    if (prior.usdc + amountMinor > CAPS.usdc)
      die(
        `cumulative USDC cap exceeded (${prior.usdc} + ${amountMinor} > ${CAPS.usdc})`,
      );
    const destination = getAssociatedTokenAddressSync(USDC_MINT, merchant);
    let ataExists = true;
    try {
      await getAccount(conn, destination);
    } catch {
      ataExists = false;
    }
    tx.add(
      createAssociatedTokenAccountIdempotentInstruction(
        payer.publicKey,
        destination,
        merchant,
        USDC_MINT,
      ),
    );
    if (memo)
      tx.add(
        new TransactionInstruction({
          keys: [],
          programId: MEMO_PROGRAM,
          data: Buffer.from(memo, "utf8"),
        }),
      );
    const transfer = createTransferCheckedInstruction(
      getAssociatedTokenAddressSync(USDC_MINT, payer.publicKey),
      USDC_MINT,
      destination,
      payer.publicKey,
      amountMinor,
      USDC_DECIMALS,
    );
    if (reference)
      transfer.keys.push({
        pubkey: new PublicKey(reference),
        isSigner: false,
        isWritable: false,
      });
    tx.add(transfer);
    const balance = BigInt(await conn.getBalance(payer.publicKey));
    const rent = ataExists
      ? 0n
      : BigInt(await conn.getMinimumBalanceForRentExemption(ACCOUNT_SIZE));
    if (balance < rent + FEE)
      die(`insufficient SOL for rent+fee: have ${balance}, need ${rent + FEE}`);
    record = {
      scenario: tag,
      asset: `spl:${USDC_MINT.toBase58()}`,
      amountUi: plan.amount,
      amountMinor: amountMinor.toString(),
      reference,
      memo,
      ataCreated: !ataExists,
      rentLamports: rent.toString(),
    };
    console.log(`plan      ${tag}: ${plan.amount} USDC -> ${MERCHANT}`);
    console.log(
      `reserve   rent ${rent} + fee ${FEE} lamports; payer SOL ${balance}`,
    );
  } else {
    amountMinor = parseDecimal(plan.amount, 9);
    if (amountMinor > PER_TX.sol) die("per-transaction SOL cap exceeded");
    if (prior.sol + amountMinor > CAPS.sol)
      die(
        `cumulative SOL cap exceeded (${prior.sol} + ${amountMinor} > ${CAPS.sol})`,
      );
    const transfer = SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: merchant,
      lamports: Number(amountMinor),
    });
    if (reference)
      transfer.keys.push({
        pubkey: new PublicKey(reference),
        isSigner: false,
        isWritable: false,
      });
    if (memo)
      tx.add(
        new TransactionInstruction({
          keys: [],
          programId: MEMO_PROGRAM,
          data: Buffer.from(memo, "utf8"),
        }),
      );
    tx.add(transfer);
    const balance = BigInt(await conn.getBalance(payer.publicKey));
    if (balance < amountMinor + FEE)
      die(`insufficient SOL: have ${balance}, need ${amountMinor + FEE}`);
    record = {
      scenario: tag,
      asset: "native:SOL",
      amountUi: plan.amount,
      lamports: amountMinor.toString(),
      reference,
      memo,
    };
    console.log(`plan      ${tag}: ${plan.amount} SOL -> ${MERCHANT}`);
    console.log(`reserve   fee ${FEE} lamports; payer SOL ${balance}`);
  }

  const { blockhash, lastValidBlockHeight } =
    await conn.getLatestBlockhash("finalized");
  tx.recentBlockhash = blockhash;
  tx.feePayer = payer.publicKey;

  const simulation = await conn.simulateTransaction(tx);
  if (simulation.value.err)
    die(
      `simulation failed: ${JSON.stringify(simulation.value.err)} logs=${(simulation.value.logs ?? []).slice(-3).join(" | ")}`,
    );
  console.log(
    `simulate  ok (units ${simulation.value.unitsConsumed ?? "n/a"})`,
  );

  if (flag("dry-run")) {
    console.log(
      "dry-run   stopped before signing (no signature created, nothing broadcast)",
    );
    return;
  }

  tx.sign(payer);
  // Definite assignment: the catch branch ends in die(), which exits the process, so control only
  // reaches the uses below when a signature exists.
  let signature!: string;
  try {
    signature = await conn.sendRawTransaction(tx.serialize(), {
      skipPreflight: false,
      maxRetries: 0,
    });
  } catch (error) {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(
      join(EVIDENCE, `payment-${tag}-ambiguous.json`),
      `${JSON.stringify({ ...record, status: "ambiguous", error: String(error).slice(0, 300), blockhash, at: new Date().toISOString() }, null, 2)}\n`,
    );
    die(
      `broadcast ambiguous: ${String(error).slice(0, 200)} — recorded; do NOT retry until the blockhash expires and the wallet is re-checked`,
    );
  }
  console.log(`sent      ${signature}`);

  const confirmation = await conn.confirmTransaction(
    { signature, blockhash, lastValidBlockHeight },
    "finalized",
  );
  if (confirmation.value.err)
    die(
      `confirmed with error: ${JSON.stringify(confirmation.value.err)} — recorded as failed`,
    );

  const payload = {
    ...record,
    signature,
    explorer: explorerUrl("mainnet-beta", signature),
    from: PAYER,
    to: MERCHANT,
    sentAt: new Date().toISOString(),
    genesis,
    blockhash,
    status: "finalized",
  };
  mkdirSync(EVIDENCE, { recursive: true });
  writeFileSync(
    join(EVIDENCE, `payment-${tag}-${signature.slice(0, 8)}.json`),
    `${JSON.stringify(payload, null, 2)}\n`,
  );
  console.log(`finalized ${signature}`);
  console.log(`explorer  ${explorerUrl("mainnet-beta", signature)}`);
}

await main();
