/**
 * Authorized Solana Mainnet demonstration fund recovery utility — local operator tool.
 *
 * Never imported by `src/` and never bundled into the Cloudflare Worker.
 * Uses local demonstration keypairs in `~/.config/elasticbanana/mainnet/` (mode 0600).
 *
 * Recovery sequence (3 transactions, all rent recovered to owner-controlled wallet first,
 * conventional SystemProgram.transfer for final SOL delivery):
 *
 *   TX 1 (merchant-receiving):
 *     - CreateAssociatedTokenAccountIdempotent for Coinbase USDC deposit address (Circle USDC)
 *     - TransferChecked 22.500000 USDC (22,500,000 minor units) -> Coinbase USDC ATA
 *     - CloseAccount merchant USDC ATA -> merchant-receiving (recovers 1,488,440 lamports rent)
 *     - Wait for finalized confirmation
 *
 *   TX 2 (payer-demo):
 *     - CloseAccount payer empty USDC ATA -> merchant-receiving (recovers 1,488,440 lamports rent)
 *     - SystemProgram.transfer (balance - exactFee) -> merchant-receiving (consolidates liquid SOL)
 *     - Wait for finalized confirmation (payer-demo retired at 0 lamports, 0 token accounts)
 *
 *   TX 3 (merchant-receiving):
 *     - Refresh finalized balance & verify 0 token accounts
 *     - SystemProgram.transfer (balance - exactFee) -> Coinbase SOL deposit address
 *     - Wait for finalized confirmation (merchant-receiving retired at 0 lamports, 0 token accounts)
 *
 * Usage:
 *   node --dns-result-order=ipv4first tools/mainnet-demo/recover-mainnet.ts --dry-run
 *   node --dns-result-order=ipv4first tools/mainnet-demo/recover-mainnet.ts --execute
 */

import {
  ACCOUNT_SIZE,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { sanitizeRpcEndpoint } from "../../src/core/redact.ts";
import { explorerUrl } from "../../src/core/solana.ts";

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const USDC_DECIMALS = 6;

const MERCHANT_PUBKEY_STR = "Ek5fPTgzhuHwYRYqkcxGBDa7HhYsBMVBwzqozbZVQPDC";
const PAYER_PUBKEY_STR = "2SVntN2jSzvxewZC1zMgBWYx3275mBHe1FziWJPxyHj3";

// Owner-authorized Coinbase Solana Mainnet deposit addresses (2026-12-09).
const DEST_SOL = new PublicKey("HNY6MVQkP3cqTeMq3Yyi6Lm4BJE6dTLve8fCh9a4sz8P");
const DEST_USDC = new PublicKey("A2X5pNVAfaT2HhEZUoARyYmaQdSPDrrFb51ErBM8mHvp");

const EXPECTED_SNAPSHOT_SHA256 = "6a62f9d72a38802a63deebe9c834a975c5c1ee6ecb79c5de9662593c4a987ac9";
const SNAPSHOT_PATH = join(process.cwd(), "evidence", "phase4-mainnet", "final-mainnet-snapshot.sql");
const OUTPUT_PATH = join(process.cwd(), "evidence", "phase4-mainnet", "recovery-execution.json");
const MAINNET_WORKER_BASE = "https://ledgerhound-mainnet.hmarquardt.workers.dev";
const SAMPLE_RETIRED_REF = "G9FsRmEH8oAg3xCZkdALA5izBgdL2hM9GJNBLF8gr8As";
const WALLET_DIR = join(homedir(), ".config/elasticbanana/mainnet");

const EXPECTED_MERCHANT_SOL = 80_000_000n;
const EXPECTED_MERCHANT_USDC = 22_500_000n;
const EXPECTED_PAYER_SOL = 8_486_560n;
const EXPECTED_ATA_RENT_EACH = 1_488_440n;

function die(message: string): never {
  console.error(`REFUSED  ${message}`);
  process.exit(1);
}

function formatSol(lamports: bigint): string {
  const neg = lamports < 0n ? "-" : "";
  const abs = lamports < 0n ? -lamports : lamports;
  const whole = abs / 1_000_000_000n;
  const frac = (abs % 1_000_000_000n).toString().padStart(9, "0");
  return `${neg}${whole}.${frac}`;
}

function loadKeypair(filename: string, expectedPubkey: string): Keypair {
  const fullPath = join(WALLET_DIR, filename);
  if (!existsSync(fullPath)) die(`missing keypair file: ${fullPath}`);
  const mode = statSync(fullPath).mode & 0o777;
  if (mode !== 0o600) die(`keypair ${filename} has mode ${mode.toString(8)}, expected 600`);
  const secret = JSON.parse(readFileSync(fullPath, "utf8")) as number[];
  const kp = Keypair.fromSecretKey(new Uint8Array(secret));
  if (kp.publicKey.toBase58() !== expectedPubkey) {
    die(`${filename} derives ${kp.publicKey.toBase58()}, expected ${expectedPubkey}`);
  }
  return kp;
}

interface StepRecord {
  step: number;
  name: string;
  signer: string;
  status: "simulated" | "submitted" | "finalized" | "failed" | "ambiguous";
  signature: string | null;
  explorerUrl: string | null;
  slot: number | null;
  feeLamports: string;
  details: Record<string, unknown>;
  simulationLogs?: string[];
  error?: string;
}

async function waitFinalized(
  conn: Connection,
  signature: string,
  lastValidBlockHeight: number,
): Promise<{ status: "finalized" | "failed" | "ambiguous"; slot: number | null; err?: string }> {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const res = await conn.getSignatureStatuses([signature], { searchTransactionHistory: true });
    const st = res.value[0];
    if (st) {
      if (st.err) {
        return { status: "failed", slot: st.slot, err: JSON.stringify(st.err) };
      }
      if (st.confirmationStatus === "finalized") {
        return { status: "finalized", slot: st.slot };
      }
    }
    const bh = await conn.getBlockHeight("finalized");
    if (bh > lastValidBlockHeight + 10) {
      // One final history check before declaring ambiguous.
      const finalCheck = await conn.getSignatureStatuses([signature], { searchTransactionHistory: true });
      const fst = finalCheck.value[0];
      if (fst && !fst.err && fst.confirmationStatus === "finalized") {
        return { status: "finalized", slot: fst.slot };
      }
      return {
        status: "ambiguous",
        slot: fst?.slot ?? null,
        err: `block height ${bh} exceeded lastValidBlockHeight ${lastValidBlockHeight} without finalized confirmation`,
      };
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  return { status: "ambiguous", slot: null, err: "timed out waiting 180s for finalized confirmation" };
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const execute = process.argv.includes("--execute");
  if (dryRun === execute) {
    die("pass exactly one of --dry-run or --execute");
  }

  // 1. Refuse if a prior run left an ambiguous or completed execution record.
  if (execute && existsSync(OUTPUT_PATH)) {
    const prior = JSON.parse(readFileSync(OUTPUT_PATH, "utf8")) as { status?: string; steps?: StepRecord[] };
    if (prior.status === "COMPLETED") die(`recovery already marked COMPLETED in ${OUTPUT_PATH}`);
    if (prior.steps?.some((s) => s.status === "ambiguous" || s.status === "submitted")) {
      die(`prior recovery record has ambiguous/submitted step(s); inspect ${OUTPUT_PATH} before taking any action`);
    }
  }

  // 2. Verify pre-recovery snapshot integrity.
  if (!existsSync(SNAPSHOT_PATH)) die(`missing final snapshot at ${SNAPSHOT_PATH}`);
  const snapshotSha = createHash("sha256").update(readFileSync(SNAPSHOT_PATH)).digest("hex");
  if (snapshotSha !== EXPECTED_SNAPSHOT_SHA256) {
    die(`snapshot SHA-256 mismatch: ${snapshotSha} vs ${EXPECTED_SNAPSHOT_SHA256}`);
  }

  // 3. Verify live deployed Mainnet Worker has ingestion, investigations, and payment requests disabled.
  const verRes = await fetch(`${MAINNET_WORKER_BASE}/version.json`);
  if (verRes.status !== 200) die(`Mainnet Worker /version.json returned HTTP ${verRes.status}`);
  const ver = (await verRes.json()) as Record<string, unknown>;
  if (ver.network !== "mainnet-beta") die(`Worker network is ${String(ver.network)}, expected mainnet-beta`);
  if (ver.ingestEnabled !== false) die("Mainnet Worker ingestEnabled must be false before recovery");
  if (ver.investigationsEnabled !== false) die("Mainnet Worker investigationsEnabled must be false before recovery");
  if (ver.paymentRequestsDisabled !== true) die("Mainnet Worker paymentRequestsDisabled must be true before recovery");
  const qrRes = await fetch(`${MAINNET_WORKER_BASE}/pay/${SAMPLE_RETIRED_REF}/qr.svg`, { redirect: "manual" });
  if (qrRes.status !== 410) die(`Retired QR endpoint returned HTTP ${qrRes.status}, expected 410`);

  // 4. Load & verify local demonstration keypairs.
  const merchantKp = loadKeypair("merchant-receiving.json", MERCHANT_PUBKEY_STR);
  const payerKp = loadKeypair("payer-demo.json", PAYER_PUBKEY_STR);

  // 5. Connect to Solana Mainnet and verify genesis hash & destination compatibility.
  const rpcUrl = process.env.MAINNET_RPC_URL || "https://api.mainnet-beta.solana.com";
  const conn = new Connection(rpcUrl, "finalized");
  const genesis = await conn.getGenesisHash();
  if (genesis !== MAINNET_GENESIS) die(`genesis hash ${genesis} does not match Solana Mainnet`);

  if (!PublicKey.isOnCurve(DEST_SOL.toBytes())) die("DEST_SOL is not on-curve");
  if (!PublicKey.isOnCurve(DEST_USDC.toBytes())) die("DEST_USDC is not on-curve");

  const destSolInfo = await conn.getAccountInfo(DEST_SOL, "finalized");
  if (destSolInfo && destSolInfo.owner.toBase58() !== SystemProgram.programId.toBase58()) {
    die(`DEST_SOL is owned by ${destSolInfo.owner.toBase58()}, not SystemProgram`);
  }
  const destUsdcInfo = await conn.getAccountInfo(DEST_USDC, "finalized");
  if (destUsdcInfo && destUsdcInfo.owner.toBase58() !== SystemProgram.programId.toBase58()) {
    die(`DEST_USDC is owned by ${destUsdcInfo.owner.toBase58()}, not SystemProgram`);
  }

  const usdcMintInfo = await conn.getParsedAccountInfo(USDC_MINT, "finalized");
  const mintParsed = (usdcMintInfo.value?.data as { parsed?: { info?: { decimals?: number; isInitialized?: boolean } } } | undefined)?.parsed?.info;
  if (
    usdcMintInfo.value?.owner.toBase58() !== TOKEN_PROGRAM_ID.toBase58() ||
    mintParsed?.decimals !== USDC_DECIMALS ||
    mintParsed?.isInitialized !== true
  ) {
    die("Circle USDC mint verification failed");
  }

  // 6. Refresh finalized source balances and verify exact match to manifest.
  const merchantBalBefore = BigInt(await conn.getBalance(merchantKp.publicKey, "finalized"));
  const payerBalBefore = BigInt(await conn.getBalance(payerKp.publicKey, "finalized"));
  const merchantTas = await conn.getParsedTokenAccountsByOwner(merchantKp.publicKey, { programId: TOKEN_PROGRAM_ID }, "finalized");
  const payerTas = await conn.getParsedTokenAccountsByOwner(payerKp.publicKey, { programId: TOKEN_PROGRAM_ID }, "finalized");

  if (merchantBalBefore !== EXPECTED_MERCHANT_SOL) {
    die(`unexpected merchant SOL balance: ${merchantBalBefore} vs ${EXPECTED_MERCHANT_SOL}`);
  }
  if (payerBalBefore !== EXPECTED_PAYER_SOL) {
    die(`unexpected payer SOL balance: ${payerBalBefore} vs ${EXPECTED_PAYER_SOL}`);
  }
  if (merchantTas.value.length !== 1) die(`expected 1 merchant token account, found ${merchantTas.value.length}`);
  if (payerTas.value.length !== 1) die(`expected 1 payer token account, found ${payerTas.value.length}`);

  const merchantAta = merchantTas.value[0]!;
  const payerAta = payerTas.value[0]!;
  const merchantUsdcInfo = merchantAta.account.data.parsed.info as { mint: string; tokenAmount: { amount: string } };
  const payerUsdcInfo = payerAta.account.data.parsed.info as { mint: string; tokenAmount: { amount: string } };

  if (merchantUsdcInfo.mint !== USDC_MINT.toBase58() || BigInt(merchantUsdcInfo.tokenAmount.amount) !== EXPECTED_MERCHANT_USDC) {
    die(`unexpected merchant USDC ATA: mint=${merchantUsdcInfo.mint} amount=${merchantUsdcInfo.tokenAmount.amount}`);
  }
  if (payerUsdcInfo.mint !== USDC_MINT.toBase58() || BigInt(payerUsdcInfo.tokenAmount.amount) !== 0n) {
    die(`unexpected payer USDC ATA: mint=${payerUsdcInfo.mint} amount=${payerUsdcInfo.tokenAmount.amount}`);
  }
  if (BigInt(merchantAta.account.lamports) !== EXPECTED_ATA_RENT_EACH || BigInt(payerAta.account.lamports) !== EXPECTED_ATA_RENT_EACH) {
    die(`unexpected ATA rent lamports: merchant=${merchantAta.account.lamports}, payer=${payerAta.account.lamports}`);
  }

  const destUsdcAta = getAssociatedTokenAddressSync(USDC_MINT, DEST_USDC, false);
  const destUsdcAtaExisting = await conn.getAccountInfo(destUsdcAta, "finalized");
  const destAtaRent = destUsdcAtaExisting ? 0n : BigInt(await conn.getMinimumBalanceForRentExemption(ACCOUNT_SIZE, "finalized"));

  const preflight = {
    checkedAt: new Date().toISOString(),
    mode: dryRun ? "DRY_RUN" : "EXECUTE",
    rpcEndpoint: sanitizeRpcEndpoint(rpcUrl),
    genesisHash: genesis,
    workerVersion: ver,
    retiredQrHttpStatus: qrRes.status,
    snapshotSha256: snapshotSha,
    destinations: {
      solAddress: DEST_SOL.toBase58(),
      usdcOwnerAddress: DEST_USDC.toBase58(),
      usdcDerivedAta: destUsdcAta.toBase58(),
      usdcAtaExistedBefore: Boolean(destUsdcAtaExisting),
      usdcAtaCreationRentLamports: destAtaRent.toString(),
    },
    startingBalances: {
      merchantSolLamports: merchantBalBefore.toString(),
      merchantUsdcMinor: EXPECTED_MERCHANT_USDC.toString(),
      merchantAtaPubkey: merchantAta.pubkey.toBase58(),
      merchantAtaRentLamports: merchantAta.account.lamports.toString(),
      payerSolLamports: payerBalBefore.toString(),
      payerUsdcMinor: "0",
      payerAtaPubkey: payerAta.pubkey.toBase58(),
      payerAtaRentLamports: payerAta.account.lamports.toString(),
      grossSolLamports: (merchantBalBefore + payerBalBefore + BigInt(merchantAta.account.lamports) + BigInt(payerAta.account.lamports)).toString(),
    },
  };

  console.log("PREFLIGHT OK:", JSON.stringify(preflight, null, 2));

  const steps: StepRecord[] = [];
  const persist = (status: string, extra: Record<string, unknown> = {}): void => {
    if (!execute) return;
    writeFileSync(
      OUTPUT_PATH,
      `${JSON.stringify({ status, preflight, steps, ...extra }, null, 2)}\n`,
    );
  };

  // --- TX 1: Create Coinbase USDC ATA (idempotent) + Transfer 22.50 USDC + Close merchant ATA to merchant ---
  const buildTx1 = async () => {
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("finalized");
    const tx = new Transaction({ feePayer: merchantKp.publicKey, recentBlockhash: blockhash });
    tx.add(
      createAssociatedTokenAccountIdempotentInstruction(
        merchantKp.publicKey,
        destUsdcAta,
        DEST_USDC,
        USDC_MINT,
      ),
      createTransferCheckedInstruction(
        merchantAta.pubkey,
        USDC_MINT,
        destUsdcAta,
        merchantKp.publicKey,
        EXPECTED_MERCHANT_USDC,
        USDC_DECIMALS,
      ),
      createCloseAccountInstruction(
        merchantAta.pubkey,
        merchantKp.publicKey, // Rent recovered to owner-controlled demonstration wallet (NOT Coinbase)
        merchantKp.publicKey,
      ),
    );
    const feeRes = await conn.getFeeForMessage(tx.compileMessage(), "finalized");
    if (feeRes.value === null) die("TX 1 getFeeForMessage returned null");
    const sim = await conn.simulateTransaction(tx);
    if (sim.value.err) die(`TX 1 simulation failed: ${JSON.stringify(sim.value.err)}\n${(sim.value.logs ?? []).join("\n")}`);
    return { tx, fee: BigInt(feeRes.value), lastValidBlockHeight, logs: sim.value.logs ?? [] };
  };

  // --- TX 2: Close payer empty USDC ATA to merchant + consolidate remaining payer SOL to merchant ---
  const buildTx2 = async (payerBalance: bigint) => {
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("finalized");
    // Measure exact fee on the 2-instruction message first
    const probeTx = new Transaction({ feePayer: payerKp.publicKey, recentBlockhash: blockhash }).add(
      createCloseAccountInstruction(payerAta.pubkey, merchantKp.publicKey, payerKp.publicKey),
      SystemProgram.transfer({ fromPubkey: payerKp.publicKey, toPubkey: merchantKp.publicKey, lamports: 1 }),
    );
    const feeRes = await conn.getFeeForMessage(probeTx.compileMessage(), "finalized");
    if (feeRes.value === null) die("TX 2 getFeeForMessage returned null");
    const fee = BigInt(feeRes.value);
    const transferLamports = payerBalance - fee;
    if (transferLamports <= 0n) die(`TX 2 insufficient payer balance ${payerBalance} for fee ${fee}`);
    const tx = new Transaction({ feePayer: payerKp.publicKey, recentBlockhash: blockhash }).add(
      createCloseAccountInstruction(
        payerAta.pubkey,
        merchantKp.publicKey, // Rent recovered to owner-controlled demonstration wallet (NOT Coinbase)
        payerKp.publicKey,
      ),
      SystemProgram.transfer({
        fromPubkey: payerKp.publicKey,
        toPubkey: merchantKp.publicKey,
        lamports: transferLamports,
      }),
    );
    const sim = await conn.simulateTransaction(tx);
    if (sim.value.err) die(`TX 2 simulation failed: ${JSON.stringify(sim.value.err)}\n${(sim.value.logs ?? []).join("\n")}`);
    return { tx, fee, transferLamports, lastValidBlockHeight, logs: sim.value.logs ?? [] };
  };

  // --- TX 3: Conventional native SOL transfer of all consolidated SOL from merchant -> Coinbase SOL ---
  const buildTx3 = async (merchantBalance: bigint) => {
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("finalized");
    const probeTx = new Transaction({ feePayer: merchantKp.publicKey, recentBlockhash: blockhash }).add(
      SystemProgram.transfer({ fromPubkey: merchantKp.publicKey, toPubkey: DEST_SOL, lamports: 1 }),
    );
    const feeRes = await conn.getFeeForMessage(probeTx.compileMessage(), "finalized");
    if (feeRes.value === null) die("TX 3 getFeeForMessage returned null");
    const fee = BigInt(feeRes.value);
    const transferLamports = merchantBalance - fee;
    if (transferLamports <= 0n) die(`TX 3 insufficient merchant balance ${merchantBalance} for fee ${fee}`);
    const tx = new Transaction({ feePayer: merchantKp.publicKey, recentBlockhash: blockhash }).add(
      SystemProgram.transfer({
        fromPubkey: merchantKp.publicKey,
        toPubkey: DEST_SOL,
        lamports: transferLamports,
      }),
    );
    const sim = await conn.simulateTransaction(tx);
    if (sim.value.err) die(`TX 3 simulation failed: ${JSON.stringify(sim.value.err)}\n${(sim.value.logs ?? []).join("\n")}`);
    return { tx, fee, transferLamports, lastValidBlockHeight, logs: sim.value.logs ?? [] };
  };

  if (dryRun) {
    const s1 = await buildTx1();
    const s2 = await buildTx2(payerBalBefore);
    // Simulate TX 3 against current merchant balance (pre-consolidation) to prove instruction & destination validity.
    const s3 = await buildTx3(merchantBalBefore);
    const expectedMerchantAfterTx1 = merchantBalBefore - destAtaRent + EXPECTED_ATA_RENT_EACH - s1.fee;
    const expectedMerchantAfterTx2 = expectedMerchantAfterTx1 + EXPECTED_ATA_RENT_EACH + s2.transferLamports;
    const expectedFinalSolToCoinbase = expectedMerchantAfterTx2 - s3.fee;

    console.log("DRY_RUN SIMULATIONS ALL PASSED:", JSON.stringify({
      tx1: { feeLamports: s1.fee.toString(), usdcMinor: EXPECTED_MERCHANT_USDC.toString(), destAtaRentLamports: destAtaRent.toString(), recoveredRentToMerchant: EXPECTED_ATA_RENT_EACH.toString(), logsCount: s1.logs.length },
      tx2: { feeLamports: s2.fee.toString(), recoveredRentToMerchant: EXPECTED_ATA_RENT_EACH.toString(), consolidatedSolToMerchant: s2.transferLamports.toString(), logsCount: s2.logs.length },
      tx3: { feeLamports: s3.fee.toString(), simulatedWithCurrentLamports: s3.transferLamports.toString(), projectedFinalSolLamports: expectedFinalSolToCoinbase.toString(), projectedFinalSolUi: formatSol(expectedFinalSolToCoinbase), logsCount: s3.logs.length },
      projectedConservation: {
        grossSolLamports: (merchantBalBefore + payerBalBefore + 2n * EXPECTED_ATA_RENT_EACH).toString(),
        finalSolToCoinbaseLamports: expectedFinalSolToCoinbase.toString(),
        destUsdcAtaRentLamports: destAtaRent.toString(),
        totalNetworkFeesLamports: (s1.fee + s2.fee + s3.fee).toString(),
        balanced: expectedFinalSolToCoinbase + destAtaRent + s1.fee + s2.fee + s3.fee === merchantBalBefore + payerBalBefore + 2n * EXPECTED_ATA_RENT_EACH,
      },
    }, null, 2));
    return;
  }

  // ===================== PHASE 2: AUTHORIZED EXECUTION =====================
  const executeStep = async (
    stepNum: number,
    name: string,
    signerKp: Keypair,
    built: { tx: Transaction; fee: bigint; lastValidBlockHeight: number; logs: string[] },
    details: Record<string, unknown>,
  ): Promise<StepRecord> => {
    built.tx.sign(signerKp);
    const raw = built.tx.serialize();
    const signature = await conn.sendRawTransaction(raw, {
      skipPreflight: false,
      preflightCommitment: "finalized",
      maxRetries: 0,
    });
    const rec: StepRecord = {
      step: stepNum,
      name,
      signer: signerKp.publicKey.toBase58(),
      status: "submitted",
      signature,
      explorerUrl: explorerUrl("mainnet-beta", signature),
      slot: null,
      feeLamports: built.fee.toString(),
      details,
    };
    steps.push(rec);
    persist("IN_PROGRESS");
    console.log(`TX ${stepNum} SUBMITTED: ${signature} — waiting for finalized confirmation...`);

    const outcome = await waitFinalized(conn, signature, built.lastValidBlockHeight);
    rec.status = outcome.status;
    rec.slot = outcome.slot;
    if (outcome.err) rec.error = outcome.err;
    persist(outcome.status === "finalized" ? "IN_PROGRESS" : "HALTED");

    if (outcome.status !== "finalized") {
      die(`TX ${stepNum} (${signature}) did not finalize (${outcome.status}): ${outcome.err ?? "unknown"} — halting without retry`);
    }
    console.log(`TX ${stepNum} FINALIZED at slot ${outcome.slot}: ${rec.explorerUrl}`);
    return rec;
  };

  // Step 1: USDC recovery + merchant ATA rent recovery to merchant-receiving
  const b1 = await buildTx1();
  await executeStep(1, "usdc_recovery_and_merchant_ata_close", merchantKp, b1, {
    usdcTransferredMinor: EXPECTED_MERCHANT_USDC.toString(),
    usdcTransferredUi: "22.500000",
    destUsdcOwner: DEST_USDC.toBase58(),
    destUsdcAta: destUsdcAta.toBase58(),
    destUsdcAtaCreationRentLamports: destAtaRent.toString(),
    closedAta: merchantAta.pubkey.toBase58(),
    recoveredRentLamports: EXPECTED_ATA_RENT_EACH.toString(),
    rentDestination: merchantKp.publicKey.toBase58(),
  });

  // Verify finalized post-TX-1 state before proceeding to Step 2
  const merchantTasAfter1 = await conn.getParsedTokenAccountsByOwner(merchantKp.publicKey, { programId: TOKEN_PROGRAM_ID }, "finalized");
  if (merchantTasAfter1.value.length !== 0) die(`expected 0 merchant token accounts after TX 1, found ${merchantTasAfter1.value.length}`);
  const destUsdcAtaAfter1 = await conn.getParsedAccountInfo(destUsdcAta, "finalized");
  const destUsdcAmtAfter1 = (destUsdcAtaAfter1.value?.data as { parsed?: { info?: { tokenAmount?: { amount?: string } } } } | undefined)?.parsed?.info?.tokenAmount?.amount;
  if (destUsdcAmtAfter1 !== EXPECTED_MERCHANT_USDC.toString()) {
    die(`expected destination USDC ATA balance ${EXPECTED_MERCHANT_USDC}, got ${String(destUsdcAmtAfter1)}`);
  }

  // Step 2: Close payer ATA to merchant-receiving + consolidate remaining payer SOL to merchant-receiving
  const livePayerBal = BigInt(await conn.getBalance(payerKp.publicKey, "finalized"));
  const b2 = await buildTx2(livePayerBal);
  await executeStep(2, "payer_ata_close_and_sol_consolidation", payerKp, b2, {
    closedAta: payerAta.pubkey.toBase58(),
    recoveredRentLamports: EXPECTED_ATA_RENT_EACH.toString(),
    consolidatedSolLamports: b2.transferLamports.toString(),
    totalToMerchantLamports: (EXPECTED_ATA_RENT_EACH + b2.transferLamports).toString(),
    consolidationWallet: merchantKp.publicKey.toBase58(),
  });

  // Verify finalized post-TX-2 state before Step 3
  const payerBalAfter2 = BigInt(await conn.getBalance(payerKp.publicKey, "finalized"));
  const payerTasAfter2 = await conn.getParsedTokenAccountsByOwner(payerKp.publicKey, { programId: TOKEN_PROGRAM_ID }, "finalized");
  if (payerBalAfter2 !== 0n || payerTasAfter2.value.length !== 0) {
    die(`unexpected payer post-TX-2 state: balance=${payerBalAfter2}, tokenAccounts=${payerTasAfter2.value.length}`);
  }

  // Step 3: Conventional native SOL transfer of all consolidated SOL to Coinbase SOL deposit address
  const liveMerchantBal = BigInt(await conn.getBalance(merchantKp.publicKey, "finalized"));
  const merchantTasBefore3 = await conn.getParsedTokenAccountsByOwner(merchantKp.publicKey, { programId: TOKEN_PROGRAM_ID }, "finalized");
  if (merchantTasBefore3.value.length !== 0) die(`expected 0 merchant token accounts before TX 3`);
  const b3 = await buildTx3(liveMerchantBal);
  await executeStep(3, "native_sol_recovery_to_coinbase", merchantKp, b3, {
    transferKind: "SystemProgram.transfer",
    destinationSolAddress: DEST_SOL.toBase58(),
    solTransferredLamports: b3.transferLamports.toString(),
    solTransferredUi: formatSol(b3.transferLamports),
  });

  // ===================== PHASE 3: FINALIZED VERIFICATION =====================
  const merchantFinalBal = BigInt(await conn.getBalance(merchantKp.publicKey, "finalized"));
  const payerFinalBal = BigInt(await conn.getBalance(payerKp.publicKey, "finalized"));
  const destSolFinalBal = BigInt(await conn.getBalance(DEST_SOL, "finalized"));
  const destUsdcFinalInfo = await conn.getParsedAccountInfo(destUsdcAta, "finalized");
  const destUsdcFinalAmt = (destUsdcFinalInfo.value?.data as { parsed?: { info?: { tokenAmount?: { amount?: string; uiAmountString?: string } } } } | undefined)?.parsed?.info?.tokenAmount;
  const merchantFinalTas = await conn.getParsedTokenAccountsByOwner(merchantKp.publicKey, { programId: TOKEN_PROGRAM_ID }, "finalized");
  const payerFinalTas = await conn.getParsedTokenAccountsByOwner(payerKp.publicKey, { programId: TOKEN_PROGRAM_ID }, "finalized");

  const totalFees = b1.fee + b2.fee + b3.fee;
  const grossSol = merchantBalBefore + payerBalBefore + 2n * EXPECTED_ATA_RENT_EACH;
  const verification = {
    verifiedAt: new Date().toISOString(),
    onChainFinalizedOnlyNote: "On-chain finalization confirms Solana Mainnet delivery only; Coinbase account credit must be confirmed separately by the owner in Coinbase.",
    keypairsRetained: true,
    merchantRemainingLamports: merchantFinalBal.toString(),
    merchantRemainingTokenAccounts: merchantFinalTas.value.length,
    payerRemainingLamports: payerFinalBal.toString(),
    payerRemainingTokenAccounts: payerFinalTas.value.length,
    destinationUsdcAta: destUsdcAta.toBase58(),
    destinationUsdcMinor: destUsdcFinalAmt?.amount ?? "unknown",
    destinationUsdcUi: destUsdcFinalAmt?.uiAmountString ?? "unknown",
    destinationUsdcAtaRentLamports: (destUsdcFinalInfo.value?.lamports ?? 0).toString(),
    destinationSolAddress: DEST_SOL.toBase58(),
    destinationSolLamports: destSolFinalBal.toString(),
    destinationSolUi: formatSol(destSolFinalBal),
    recoveredAtaRentLamports: (2n * EXPECTED_ATA_RENT_EACH).toString(),
    recoveredAtaRentSolUi: formatSol(2n * EXPECTED_ATA_RENT_EACH),
    totalNetworkFeesLamports: totalFees.toString(),
    totalNetworkFeesSolUi: formatSol(totalFees),
    conservationCheck: {
      grossSolLamports: grossSol.toString(),
      deliveredSolLamports: b3.transferLamports.toString(),
      destUsdcAtaRentLamports: destAtaRent.toString(),
      totalFeesLamports: totalFees.toString(),
      remainingDemoLamports: (merchantFinalBal + payerFinalBal).toString(),
      balanced: b3.transferLamports + destAtaRent + totalFees + merchantFinalBal + payerFinalBal === grossSol,
    },
  };

  persist("COMPLETED_AWAITING_OWNER_COINBASE_CONFIRMATION", { verification });
  console.log("RECOVERY COMPLETE & VERIFIED:", JSON.stringify(verification, null, 2));
}

await main();
