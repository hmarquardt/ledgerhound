/**
 * Stage 1 — discovery.
 *
 * Finds candidate signatures for the merchant wallet and for each open invoice
 * reference, then records them as work items. Two rules matter:
 *
 *   1. A cursor only moves forward over a page whose transactions are all in a
 *      terminal state. If anything on the page is still unresolved the cursor stays
 *      put and the page is re-read next run (cheap, because recording is
 *      idempotent). A cursor therefore can never skip unprocessed work.
 *   2. Discovery only records signatures. It never fetches, values or reconciles,
 *      so a failure later cannot lose the fact that a payment exists.
 */

import { getSignaturesForAddress } from "../core/solana.ts";
import type { SignatureInfo } from "../core/solana.ts";
import { getCursor, listOpenInvoices } from "../db/queries.ts";
import { recordDiscovery } from "../db/store.ts";
import { BudgetExceeded, budgetedRpc } from "./context.ts";
import type { PipelineDeps } from "./context.ts";

export interface DiscoveryStats {
  addressesPolled: number;
  pagesRead: number;
  signaturesSeen: number;
  cursorsAdvanced: number;
  cursorsHeld: number;
  errors: string[];
  /** Pages read this run, so the orchestrator can advance cursors once work clears. */
  pages: Array<{
    address: string;
    cursorType: "reference" | "wallet";
    label: string;
    oldestSignature: string;
    oldestSlot: number | null;
  }>;
}

export interface DiscoveryTarget {
  readonly address: string;
  readonly cursorType: "reference" | "wallet";
  readonly label: string;
}

const PAGE_LIMIT = 25;

export async function discoveryTargets(deps: PipelineDeps): Promise<DiscoveryTarget[]> {
  const targets: DiscoveryTarget[] = [
    { address: deps.merchant.wallet_address, cursorType: "wallet", label: "merchant wallet" },
  ];
  const invoices = await listOpenInvoices(deps.db, deps.merchant.id);
  for (const invoice of invoices) {
    targets.push({ address: invoice.reference, cursorType: "reference", label: invoice.invoice_number });
  }
  return targets;
}

/** Fetches the page only; recording and cursor movement are separate steps. */
async function readPage(
  deps: PipelineDeps,
  target: DiscoveryTarget,
): Promise<{ page: SignatureInfo[]; before: string | null }> {
  const cursor = await getCursor(deps.db, deps.merchant.network, target.address, target.cursorType);
  const before = cursor?.last_signature ?? null;
  const rpc = budgetedRpc(deps);
  const page = await getSignaturesForAddress(rpc, target.address, {
    limit: PAGE_LIMIT,
    before,
    commitment: "finalized",
  });
  return { page, before };
}

export async function runDiscovery(deps: PipelineDeps): Promise<DiscoveryStats> {
  const stats: DiscoveryStats = {
    addressesPolled: 0,
    pagesRead: 0,
    signaturesSeen: 0,
    cursorsAdvanced: 0,
    cursorsHeld: 0,
    errors: [],
    pages: [],
  };

  const targets = await discoveryTargets(deps);
  for (const target of targets) {
    try {
      const { page } = await readPage(deps, target);
      stats.addressesPolled += 1;
      stats.pagesRead += 1;
      stats.signaturesSeen += page.length;

      if (page.length === 0) continue;

      await recordDiscovery(deps.db, {
        network: deps.merchant.network,
        address: target.address,
        source: target.cursorType,
        signatures: page,
        now: deps.nowIso(),
      });

      // Cursor advancement is decided at the END of the run (see advanceSafeCursors),
      // once verification and reconciliation have had their chance to clear the page.
      // Deciding here would delay recovery by a whole run without making it safer.
      const oldest = page[page.length - 1] as SignatureInfo;
      stats.pages.push({
        address: target.address,
        cursorType: target.cursorType,
        label: target.label,
        oldestSignature: oldest.signature,
        oldestSlot: oldest.slot,
      });
    } catch (error) {
      if (error instanceof BudgetExceeded) throw error;
      const message = error instanceof Error ? error.message : String(error);
      stats.errors.push(`${target.label}: ${message}`);
      // A failed page read must not advance the cursor, so retry is automatic.
      stats.cursorsHeld += 1;
    }
  }

  return stats;
}

/**
 * Advances cursors only where every transaction for the address is terminal.
 * Called after reconciliation, so a page that was still in flight during discovery
 * can still be closed out in the same run.
 */
export async function advanceSafeCursors(
  deps: PipelineDeps,
  pages: DiscoveryStats["pages"],
): Promise<{ advanced: number; held: number }> {
  let advanced = 0;
  let held = 0;
  for (const page of pages) {
    const { isAddressQuiescent } = await import("../db/queries.ts");
    const { advanceCursor } = await import("../db/store.ts");
    const quiet = await isAddressQuiescent(deps.db, deps.merchant.network, page.address);
    if (!quiet) {
      held += 1;
      deps.notes.push(`cursor held for ${page.label}: unresolved transactions on this page`);
      continue;
    }
    await advanceCursor(deps.db, {
      network: deps.merchant.network,
      address: page.address,
      cursorType: page.cursorType,
      lastSignature: page.oldestSignature,
      lastSlot: page.oldestSlot,
      now: deps.nowIso(),
    });
    advanced += 1;
  }
  return { advanced, held };
}
