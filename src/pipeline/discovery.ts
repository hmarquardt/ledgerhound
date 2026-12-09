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

import { KNOWN_GENESIS_HASHES, getGenesisHash, getSignaturesForAddress } from "../core/solana.ts";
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
/** Hard stop for the backwards walk; a larger gap is reported, never silently skipped. */
const MAX_PAGES = 8;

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

/**
 * Reads the page of signatures that is *newer* than the stored cursor.
 *
 * WHY THIS IS NOT A `before` QUERY: `getSignaturesForAddress` returns the newest signatures first,
 * and `before` asks for signatures *older* than a given one. Passing the cursor as `before`
 * therefore walked backwards into history and could never see a payment that arrived after the
 * first page — the exact defect found in Phase 3.2, where a genuine transfer was invisible to
 * ingestion once a cursor existed.
 *
 * The read is now: newest page first, then keep paging backwards only until the cursor signature is
 * met, and keep the part that is newer than it. If the cursor is not found within `MAX_PAGES` the
 * sweep stops and reports a gap rather than silently skipping the signatures in between.
 */
async function readPage(
  deps: PipelineDeps,
  target: DiscoveryTarget,
): Promise<{ page: SignatureInfo[]; before: string | null; gap: boolean }> {
  const cursor = await getCursor(deps.db, deps.merchant.network, target.address, target.cursorType);
  const cursorSignature = cursor?.last_signature ?? null;
  const rpc = budgetedRpc(deps);

  const collected: SignatureInfo[] = [];
  let before: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const batch = await getSignaturesForAddress(rpc, target.address, {
      limit: PAGE_LIMIT,
      before,
      commitment: "finalized",
    });
    if (batch.length === 0) break;
    const cursorIndex = cursorSignature === null ? -1 : batch.findIndex((entry) => entry.signature === cursorSignature);
    if (cursorIndex >= 0) {
      collected.push(...batch.slice(0, cursorIndex));
      return { page: collected, before: cursorSignature, gap: false };
    }
    collected.push(...batch);
    before = (batch[batch.length - 1] as SignatureInfo).signature;
  }
  // No cursor at all: the first read is the newest page and is complete by definition.
  if (cursorSignature === null) return { page: collected, before: null, gap: false };
  // A cursor exists but was never reached: report the gap instead of pretending the page is whole.
  return { page: [], before: cursorSignature, gap: collected.length > 0 };
}

/**
 * Refuses to discover against the wrong cluster.
 *
 * WHY THIS IS IN THE MONEY PATH: a Mainnet deployment whose RPC secret pointed at Devnet would
 * reconcile test traffic against real invoices. That exact mistake was made once during Phase 4
 * preparation — the diagnostic caught it, but discovery should never depend on someone remembering to
 * look. One `getGenesisHash` per run settles it, and a mismatch fails the run before a single
 * signature is recorded.
 */
export async function assertNetworkIdentity(deps: PipelineDeps): Promise<void> {
  const hash = await getGenesisHash(budgetedRpc(deps));
  const actual = KNOWN_GENESIS_HASHES[hash] ?? "unknown";
  const expected = deps.merchant.network;
  if (actual !== expected) {
    throw new Error(
      `rpc network mismatch: the endpoint reports ${actual} (genesis ${hash.slice(0, 8)}…) but this merchant is ${expected}`,
    );
  }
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
      const { page, gap } = await readPage(deps, target);
      stats.addressesPolled += 1;
      stats.pagesRead += 1;
      stats.signaturesSeen += page.length;

      if (gap) {
        // Refuse to move the cursor across a gap we could not close: reporting it is recoverable,
        // skipping the signatures inside it would lose payments.
        stats.errors.push(`${target.label}: more than ${MAX_PAGES * PAGE_LIMIT} signatures since the cursor; run again or raise the page cap`);
        stats.cursorsHeld += 1;
        continue;
      }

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
