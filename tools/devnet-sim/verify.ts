/**
 * Independent verification of the Phase 0 Devnet payments.
 *
 * This tool does not trust the sender's records. It re-fetches each signature
 * from the RPC with `jsonParsed`, re-derives every fact from chain data, saves
 * the raw payload for audit, and reports any disagreement between chain and the
 * locally recorded expectation.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  explorerUrl,
  extractTransfers,
  getMintInfo,
  getParsedTransaction,
  getSignatureStatus,
  solscanUrl,
} from "../../src/core/solana.ts";
import type {
  ExtractionResult,
  JsonParsedTransaction,
} from "../../src/core/solana.ts";
import type { TransferFact } from "../../src/core/types.ts";
import { buildInvoices } from "../phase0/scenario.ts";
import { loadRegistry } from "./assets.ts";
import { EVIDENCE_DIR, lamportsToSolString, rpc, sleep, writeJson, writeJsonRaw } from "./lib.ts";
import type { PaymentRecord } from "./pay.ts";

interface VerifiedTransaction {
  readonly scenario: string;
  readonly signature: string;
  readonly network: "devnet";
  readonly confirmationStatus: string | null;
  readonly confirmations: number | null;
  readonly slot: number | null;
  readonly blockTime: number | null;
  readonly blockTimeIso: string | null;
  readonly feePayer: string | null;
  readonly mint: string;
  readonly mintDecimals: number;
  readonly mintAuthorityFromChain: string | null;
  readonly amountMinor: string;
  readonly amountUi: string;
  readonly fromAccount: string;
  readonly toAccount: string;
  readonly toOwner: string;
  readonly referencesObserved: readonly string[];
  readonly referenceMatched: string | null;
  readonly invoiceNumber: string | null;
  readonly memo: string | null;
  readonly explorerUrl: string;
  readonly solscanUrl: string;
  readonly rawEvidencePath: string;
  readonly transactionError: string | null;
  readonly warnings: readonly { instructionIndex: number; program: string; reason: string }[];
  readonly claimsMatchChain: boolean;
  readonly mismatches: readonly string[];
}

export function uiAmount(amountMinor: bigint, decimals: number): string {
  const digits = amountMinor.toString().padStart(decimals + 1, "0");
  return `${digits.slice(0, digits.length - decimals)}.${digits.slice(digits.length - decimals)}`;
}

async function main(): Promise<void> {
  const paymentsPath = join(EVIDENCE_DIR, "payments.json");
  if (!existsSync(paymentsPath)) throw new Error("run `npm run devnet:pay` first");
  const payments = JSON.parse(await readFile(paymentsPath, "utf8")) as PaymentRecord[];

  const registry = loadRegistry();
  if (!registry) throw new Error("run `npm run devnet:assets` first");
  const pick = (key: "test-usdc" | "unsupported") => {
    const mint = registry.mints.find((entry) => entry.assetKey === key);
    if (!mint) throw new Error(`asset registry has no ${key}`);
    return mint;
  };
  const testUsdc = pick("test-usdc");
  const unsupported = pick("unsupported");
  const invoices = buildInvoices({
    testUsdcMint: testUsdc.address,
    testUsdcDecimals: testUsdc.decimals,
    unsupportedMint: unsupported.address,
    unsupportedDecimals: unsupported.decimals,
  });
  const referenceToInvoice = new Map(
    invoices.map((invoice) => [invoice.reference, invoice.invoiceNumber] as const),
  );

  const client = rpc();
  const merchant = payments[0]?.to ?? "";
  const verified: VerifiedTransaction[] = [];

  for (const payment of payments) {
    console.log(`verifying ${payment.scenario} ${payment.signature}`);
    const status = await getSignatureStatus(client, payment.signature);
    await sleep(400);
    const tx = await getParsedTransaction(client, payment.signature, "confirmed");
    await sleep(400);
    if (!tx) throw new Error(`RPC returned no transaction for ${payment.signature}`);

    const rawPath = join(EVIDENCE_DIR, "raw", `${payment.signature}.json`);
    writeJsonRaw(rawPath, { status, transaction: tx });

    const confirmationStatus = status?.confirmationStatus ?? "unknown";
    const extraction = extractTransfers(tx, {
      network: "devnet",
      signature: payment.signature,
      confirmationStatus: confirmationStatus as "confirmed",
      merchantOwner: merchant || undefined,
    });

    const mismatch: string[] = [];
    if (extraction.transfers.length === 0) mismatch.push("chain produced no merchant credit");
    if (extraction.transactionError !== null) {
      mismatch.push(`transaction failed on chain: ${extraction.transactionError}`);
    }
    if (!status || status.err !== null) mismatch.push("signature status is missing or errored");

    const credit = extraction.transfers[0] ?? null;
    const mintAddress =
      credit === null ? "none" : credit.mint.kind === "native" ? "native:SOL" : credit.mint.address;
    const mintInfo =
      credit !== null && credit.mint.kind === "spl"
        ? await getMintInfo(client, credit.mint.address)
        : null;
    await sleep(300);
    verified.push(
      assertAndRecord(payment, tx, extraction, credit, mintInfo, mismatch, merchant, {
        mintAddress,
        rawPath,
        confirmationStatus,
        status,
        referenceToInvoice,
      }),
    );
  }
  await finish(verified);
}

interface RecordContext {
  readonly mintAddress: string;
  readonly rawPath: string;
  readonly confirmationStatus: string;
  readonly status: Awaited<ReturnType<typeof getSignatureStatus>>;
  readonly referenceToInvoice: ReadonlyMap<string, string>;
}

function assertAndRecord(
  payment: PaymentRecord,
  tx: JsonParsedTransaction,
  extraction: ExtractionResult,
  credit: TransferFact | null,
  mintInfo: Awaited<ReturnType<typeof getMintInfo>>,
  mismatch: string[],
  merchant: string,
  context: RecordContext,
): VerifiedTransaction {
  if (credit !== null) {
    if (credit.amountMinor.toString() !== payment.amountMinor) {
      mismatch.push(
        `amount ${credit.amountMinor.toString()} on chain vs ${payment.amountMinor} recorded`,
      );
    }
    if (context.mintAddress !== (payment.mint ?? "native:SOL")) {
      mismatch.push(
        `mint ${context.mintAddress} on chain vs ${payment.mint ?? "native:SOL"} recorded`,
      );
    }
    if (credit.toOwner !== merchant) mismatch.push(`recipient ${credit.toOwner} is not the merchant`);
    if (payment.reference !== null && !credit.referenceCandidates.includes(payment.reference)) {
      mismatch.push(`expected reference ${payment.reference} is absent from account keys`);
    }
    if (
      payment.reference === null &&
      credit.referenceCandidates.some((key) => context.referenceToInvoice.has(key))
    ) {
      mismatch.push("transaction unexpectedly carries a known invoice reference");
    }
  }

  const matchedReference =
    credit?.referenceCandidates.find((key) => context.referenceToInvoice.has(key)) ?? null;

  return {
    scenario: payment.scenario,
    signature: payment.signature,
    network: "devnet",
    confirmationStatus: context.confirmationStatus,
    confirmations: context.status?.confirmations ?? null,
    slot: tx.slot,
    blockTime: tx.blockTime,
    blockTimeIso: tx.blockTime === null ? null : new Date(tx.blockTime * 1000).toISOString(),
    feePayer: extraction.feePayer,
    mint: context.mintAddress,
    mintDecimals: credit?.decimals ?? 0,
    mintAuthorityFromChain: mintInfo?.mintAuthority ?? null,
    amountMinor: credit?.amountMinor.toString() ?? "0",
    amountUi:
      credit === null
        ? "0"
        : credit.mint.kind === "native"
          ? lamportsToSolString(credit.amountMinor)
          : uiAmount(credit.amountMinor, credit.decimals),
    fromAccount: credit?.fromAccount ?? "",
    toAccount: credit?.toAccount ?? "",
    toOwner: credit?.toOwner ?? "",
    referencesObserved: credit?.referenceCandidates ?? [],
    referenceMatched: matchedReference,
    invoiceNumber: matchedReference ? (context.referenceToInvoice.get(matchedReference) ?? null) : null,
    memo: extraction.memo,
    explorerUrl: explorerUrl("devnet", payment.signature),
    solscanUrl: solscanUrl("devnet", payment.signature),
    rawEvidencePath: context.rawPath.replace(`${process.cwd()}/`, ""),
    transactionError: extraction.transactionError,
    warnings: extraction.warnings,
    claimsMatchChain: mismatch.length === 0,
    mismatches: mismatch,
  };
}

async function finish(verified: VerifiedTransaction[]): Promise<void> {
  writeJson(join(EVIDENCE_DIR, "transactions.json"), {
    network: "devnet",
    rpcEndpoint: process.env.LEDGERHOUND_RPC_URL ?? "https://api.devnet.solana.com",
    verifiedAt: new Date().toISOString(),
    disclaimer:
      "Devnet only, no monetary value. Amounts are integer base units; native SOL amounts are lamports.",
    transactions: verified,
  });

  const failed = verified.filter((entry) => !entry.claimsMatchChain);
  console.log(`\nverified ${verified.length} transactions, ${failed.length} with mismatches`);
  for (const entry of verified) {
    console.log(
      `  ${entry.scenario.padEnd(18)} slot=${entry.slot} status=${entry.confirmationStatus} amount=${entry.amountUi} match=${entry.claimsMatchChain}`,
    );
    for (const item of entry.mismatches) console.log(`    ! ${item}`);
  }
  if (failed.length > 0) process.exitCode = 1;
}


await main();
