/**
 * Stage 2 — verification.
 *
 * Turns a discovered signature into immutable evidence plus normalised transfer
 * facts. Nothing is inferred: a credit only exists if `jsonParsed` exposes it and
 * the receiving token account's owner is the merchant.
 *
 * Failure modes are separated on purpose:
 *   - signature not yet visible     -> "unavailable", retried later, cursor held
 *   - transaction failed on chain   -> "failed", no payment, terminal
 *   - confirmation below threshold  -> "unavailable", retried later
 *   - credits someone else          -> "ignored", terminal
 */

import { extractTransfers, getParsedTransaction, getSignatureStatus } from "../core/solana.ts";
import { listChainToFetch } from "../db/queries.ts";
import { markChainTransaction, recordVerifiedTransfers } from "../db/store.ts";
import { BudgetExceeded, budgetedRpc } from "./context.ts";
import type { PipelineDeps } from "./context.ts";

export interface VerifyStats {
  attempted: number;
  fetched: number;
  paymentsRecorded: number;
  unavailable: number;
  failed: number;
  ignored: number;
  errors: string[];
}

const MAX_ATTEMPTS = 10;

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function runVerification(deps: PipelineDeps, limit = 25): Promise<VerifyStats> {
  const stats: VerifyStats = {
    attempted: 0,
    fetched: 0,
    paymentsRecorded: 0,
    unavailable: 0,
    failed: 0,
    ignored: 0,
    errors: [],
  };

  const pending = await listChainToFetch(deps.db, deps.merchant.network, limit, MAX_ATTEMPTS);
  const rpc = budgetedRpc(deps);

  for (const candidate of pending) {
    stats.attempted += 1;
    const now = deps.nowIso();
    try {
      const status = await getSignatureStatus(rpc, candidate.signature);
      if (!status) {
        stats.unavailable += 1;
        await markChainTransaction(deps.db, {
          network: candidate.network,
          signature: candidate.signature,
          state: "unavailable",
          error: "signature not visible on this RPC yet",
          now,
        });
        continue;
      }
      if (status.err !== null && status.err !== undefined) {
        stats.failed += 1;
        await markChainTransaction(deps.db, {
          network: candidate.network,
          signature: candidate.signature,
          state: "failed",
          error: JSON.stringify(status.err),
          now,
        });
        continue;
      }
      const confirmation = status.confirmationStatus ?? "processed";
      if (confirmation !== "confirmed" && confirmation !== "finalized") {
        stats.unavailable += 1;
        await markChainTransaction(deps.db, {
          network: candidate.network,
          signature: candidate.signature,
          state: "unavailable",
          error: `confirmation ${confirmation} below required threshold`,
          now,
        });
        continue;
      }

      const tx = await getParsedTransaction(rpc, candidate.signature, "confirmed");
      if (!tx) {
        stats.unavailable += 1;
        await markChainTransaction(deps.db, {
          network: candidate.network,
          signature: candidate.signature,
          state: "unavailable",
          error: "getTransaction returned null",
          now,
        });
        continue;
      }

      const extraction = extractTransfers(tx, {
        network: deps.merchant.network as "devnet" | "mainnet-beta",
        signature: candidate.signature,
        confirmationStatus: confirmation,
        merchantOwner: deps.merchant.wallet_address,
      });

      if (extraction.transfers.length === 0) {
        stats.ignored += 1;
        await markChainTransaction(deps.db, {
          network: candidate.network,
          signature: candidate.signature,
          state: "ignored",
          error:
            extraction.warnings.map((w) => w.reason).join("; ") ||
            "no credit to the merchant wallet",
          now,
        });
        continue;
      }

      const payloadJson = JSON.stringify({ status, transaction: tx });
      await recordVerifiedTransfers(deps.db, {
        merchantId: deps.merchant.id,
        network: deps.merchant.network,
        signature: candidate.signature,
        slot: tx.slot,
        blockTime: tx.blockTime,
        confirmationStatus: confirmation,
        evidenceId: `ev:${deps.merchant.network}:${candidate.signature}`,
        payloadJson,
        payloadSha256: await sha256Hex(payloadJson),
        rpcEndpoint: deps.rpcEndpoint,
        transfers: extraction.transfers,
        now,
      });
      stats.fetched += 1;
      stats.paymentsRecorded += extraction.transfers.length;
    } catch (error) {
      if (error instanceof BudgetExceeded) throw error;
      const message = error instanceof Error ? error.message : String(error);
      stats.errors.push(`${candidate.signature}: ${message}`);
      await markChainTransaction(deps.db, {
        network: candidate.network,
        signature: candidate.signature,
        state: "unavailable",
        error: message.slice(0, 300),
        now,
      });
    }
  }

  return stats;
}
