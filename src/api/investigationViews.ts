/**
 * Investigation views.
 *
 * Everything rendered here comes from persisted rows — `investigations`,
 * `investigation_events`, `investigation_evidence`, `findings`, `proposals`,
 * `proposal_decisions`. Nothing is composed for display that was not recorded during
 * execution, which is what makes the timeline evidence rather than animation.
 */

import { all, first } from "../db/d1.ts";
import type { ExceptionRow, PaymentRow } from "../db/rows.ts";
import { labelAsset } from "../core/assets.ts";
import { explorerUrl, solscanUrl } from "../core/solana.ts";
import { formatUsdCents } from "../core/money.ts";
import {
  STATE_DESCRIPTIONS,
} from "../agent/investigation/types.ts";
import { inferenceUsageRollup, listEvents, listInvestigationEvidence } from "../db/investigations.ts";
import type { Services } from "../worker/services.ts";
import { usd } from "./html.ts";
import { investigationDetailPage, investigationsPage } from "./pages.ts";
import type { InvestigationDetailInput } from "./pages.ts";
import type { InvestigationListItem, PageContext } from "./pages.ts";
import type { InvestigationState as State } from "../agent/investigation/types.ts";

interface ListRow {
  id: string;
  state: string;
  exception_id: string;
  payment_id: string;
  signature: string | null;
  value_cents: number | null;
  created_at: string;
  updated_at: string;
  turns_used: number;
  tool_calls_used: number;
  cost_micros: number;
  /** The validated finding, when one exists. Named for the column it is selected as. */
  finding_json: string | null;
  proposal_state: string | null;
  proposed_cents: number | null;
  invoice_number: string | null;
}

export async function investigationsView(
  services: Services,
  ctx: PageContext,
): Promise<string> {
  const merchant = await services.merchantPromise;
  const rows = await all<ListRow>(
    services.db,
    `SELECT i.id, i.state, i.exception_id, i.payment_id, i.created_at, i.updated_at,
            i.turns_used, i.tool_calls_used, i.cost_micros,
            p.signature, p.value_cents,
            f.payload_json AS finding_json,
            pr.state AS proposal_state, pr.amount_cents AS proposed_cents, inv.invoice_number
       FROM investigations i
       LEFT JOIN payments p ON p.id = i.payment_id
       LEFT JOIN findings f ON f.investigation_id = i.id
       LEFT JOIN proposals pr ON pr.investigation_id = i.id
       LEFT JOIN invoices inv ON inv.id = pr.invoice_id
      WHERE i.merchant_id = ?
      ORDER BY CASE i.state WHEN 'awaiting_approval' THEN 0 WHEN 'queued' THEN 1 WHEN 'investigating' THEN 2 ELSE 3 END,
               i.updated_at DESC
      LIMIT 50`,
    merchant.id,
  );

  const items: InvestigationListItem[] = rows.map((row) => {
    // The list column is "what the agent concluded", so it shows the validated finding's own
    // summary. Before this, the query selected the finding under a name the mapper never read,
    // and every row rendered the fallback text — a display bug the Phase 2.1 screenshots caught.
    let summary: string | null = null;
    if (row.finding_json) {
      try {
        summary = (JSON.parse(row.finding_json) as { summary?: string }).summary ?? null;
      } catch {
        summary = null;
      }
    }
    return {
      id: row.id,
      state: row.state,
      exceptionId: row.exception_id,
      paymentId: row.payment_id,
      signature: row.signature,
      invoiceNumber: row.invoice_number,
      valueUsd: row.value_cents === null ? null : usd(row.value_cents),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      summary,
      proposalState: row.proposal_state,
      proposedAmountUsd: row.proposed_cents === null ? null : usd(row.proposed_cents),
      turns: row.turns_used,
      toolCalls: row.tool_calls_used,
      costMicros: row.cost_micros,
    };
  });

  const usage = await inferenceUsageRollup(services.db);
  return investigationsPage(ctx, {
    items,
    providerConfigured: services.provider.configured,
    modelName: services.settings.openRouterModel,
    pendingApprovals: items.filter((item) => item.proposalState === "awaiting_approval").length,
    spendMicros: usage.costMicros,
    scriptedCalls: usage.scriptedCalls,
    limits: {
      maxTurns: services.settings.investigationLimits.maxTurns,
      maxToolCalls: services.settings.investigationLimits.maxToolCalls,
      maxCostMicros: services.settings.investigationLimits.maxCostMicros,
    },
  });
}

interface DetailRow {
  id: string;
  merchant_id: string;
  state: string;
  trigger: string;
  exception_id: string;
  payment_id: string;
  attempts: number;
  turns_used: number;
  tool_calls_used: number;
  price_calls_used: number;
  cost_micros: number;
  defer_reason: string | null;
  error: string | null;
  model: string | null;
  provider: string | null;
  created_at: string;
  finished_at: string | null;
}

interface ProposalDetail {
  id: string;
  state: string;
  kind: string;
  amount_cents: number;
  invoice_id: string | null;
  invoice_number: string | null;
  rationale: string;
  gate_json: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  applied_allocation_id: string | null;
}

export async function loadInvestigationDetail(
  services: Services,
  investigationId: string,
): Promise<InvestigationDetailInput | null> {
  const merchant = await services.merchantPromise;
  const row = await first<DetailRow>(
    services.db,
    `SELECT * FROM investigations WHERE id = ? AND merchant_id = ?`,
    investigationId,
    merchant.id,
  );
  if (!row) return null;

  const payment = await first<PaymentRow>(services.db, `SELECT * FROM payments WHERE id = ?`, row.payment_id);
  const exception = await first<ExceptionRow>(services.db, `SELECT * FROM exceptions WHERE id = ?`, row.exception_id);
  const findingRow = await first<{ payload_json: string; schema_version: string }>(
    services.db,
    `SELECT payload_json, schema_version FROM findings WHERE investigation_id = ?`,
    row.id,
  );
  const proposal = await first<ProposalDetail>(
    services.db,
    `SELECT pr.id, pr.state, pr.kind, pr.amount_cents, pr.invoice_id, pr.rationale, pr.gate_json,
            pr.decided_by, pr.decided_at, pr.decision_note, pr.applied_allocation_id, i.invoice_number
       FROM proposals pr LEFT JOIN invoices i ON i.id = pr.invoice_id
      WHERE pr.investigation_id = ?`,
    row.id,
  );
  const decisions = await all<{ decision: string; decided_by: string; note: string | null; at: string }>(
    services.db,
    `SELECT decision, decided_by, note, at FROM proposal_decisions WHERE investigation_id = ? ORDER BY at`,
    row.id,
  );

  const network = (payment?.network ?? services.settings.network) as "devnet" | "mainnet-beta";
  const asset = labelAsset(payment?.mint ?? "native:SOL", network);
  const events = await listEvents(services.db, row.id);
  const evidence = await listInvestigationEvidence(services.db, row.id);
  const journal = await all<{ action: string; detail_json: string; created_at: string }>(
    services.db,
    `SELECT action, detail_json, created_at FROM journal WHERE entity_id = ? ORDER BY seq`,
    row.payment_id,
  );

  let finding: Parameters<typeof investigationDetailPage>[1]["finding"] = null;
  if (findingRow) {
    try {
      const parsed = JSON.parse(findingRow.payload_json) as {
        summary: string;
        facts: Array<{ statement: string; evidenceRef: string }>;
        inferences?: Array<{ statement: string; basis: string[] }>;
        candidateInvoices?: Array<{ invoiceId: string; invoiceNumber: string; outstandingCents: string; assessment: string }>;
        uncertainty: string;
        missingInformation?: string[];
        recommendedAction: { kind: string; invoiceId: string | null; amountCents: string | null; rationale: string };
        approvalRequired: boolean;
        approvalReason: string;
        disposition: string;
      };
      finding = {
        summary: parsed.summary,
        facts: parsed.facts ?? [],
        inferences: parsed.inferences ?? [],
        candidateInvoices: parsed.candidateInvoices ?? [],
        uncertainty: parsed.uncertainty,
        missingInformation: parsed.missingInformation ?? [],
        recommendedAction: parsed.recommendedAction,
        approvalRequired: parsed.approvalRequired,
        approvalReason: parsed.approvalReason,
        disposition: parsed.disposition,
        schemaVersion: findingRow.schema_version,
        raw: findingRow.payload_json,
      };
    } catch {
      finding = null;
    }
  }

  const state = row.state as State;
  return {
    investigation: {
      id: row.id,
      state: row.state,
      stateDescription: STATE_DESCRIPTIONS[state] ?? row.state,
      exceptionId: row.exception_id,
      exceptionKind: exception?.kind ?? "unknown",
      reasonCodes: exception ? (JSON.parse(exception.reason_codes_json) as string[]).join(", ") : "unknown",
      paymentId: row.payment_id,
      signature: payment?.signature ?? row.payment_id,
      network,
      assetLabel: asset.displayName,
      assetNote: asset.note,
      amount: payment ? `${payment.amount_minor} base units (${payment.mint_decimals} dp)` : "unknown",
      valueUsd: payment?.value_cents === null || payment?.value_cents === undefined ? null : formatUsdCents(BigInt(payment.value_cents)),
      blockTimeIso: payment?.block_time ? new Date(payment.block_time * 1000).toISOString() : null,
      memo: payment?.memo ?? null,
      trigger: row.trigger,
      attempts: row.attempts,
      turns: row.turns_used,
      toolCalls: row.tool_calls_used,
      priceCalls: row.price_calls_used,
      costMicros: row.cost_micros,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
      model: row.model,
      provider: row.provider,
      deferReason: row.defer_reason,
      error: row.error,
    },
    finding,
    proposal: proposal
      ? {
          id: proposal.id,
          state: proposal.state,
          kind: proposal.kind,
          amountCents: proposal.amount_cents,
          invoiceId: proposal.invoice_id,
          invoiceNumber: proposal.invoice_number,
          rationale: proposal.rationale,
          gateJson: proposal.gate_json,
          decidedBy: proposal.decided_by,
          decidedAt: proposal.decided_at,
          decisionNote: proposal.decision_note,
          allocationId: proposal.applied_allocation_id,
          decisions: decisions.map((decision) => ({
            decision: decision.decision,
            decidedBy: decision.decided_by,
            note: decision.note,
            at: decision.at,
          })),
        }
      : null,
    events: events.map((event) => ({
      seq: event.seq,
      at: event.at,
      type: event.type,
      summary: event.summary,
      detailJson: event.detail_json,
    })),
    evidence: evidence.map((item) => ({
      id: item.id,
      at: item.at,
      kind: item.kind,
      sourceRef: item.source_ref,
      endpoint: item.endpoint,
      asOfUnix: item.as_of_unix,
      payloadJson: item.payload_json,
      sha256: item.payload_sha256,
    })),
    explorerUrl: explorerUrl(network, payment?.signature ?? ""),
    solscanUrl: solscanUrl(network, payment?.signature ?? ""),
    journalEntries: journal.map((entry) => ({
      action: entry.action,
      detailJson: entry.detail_json,
      createdAt: entry.created_at,
    })),
    requestId: row.id,
  };
}

/**
 * The authenticated investigation page. The same loaded record also renders the public
 * demonstration timeline ({@link loadInvestigationDetail}), so a reader of either page is looking
 * at identical rows — only the approval affordance and the internal identifiers differ.
 */
export async function investigationDetailView(
  services: Services,
  ctx: PageContext,
  investigationId: string,
): Promise<{ found: boolean; html: string }> {
  const input = await loadInvestigationDetail(services, investigationId);
  if (!input) return { found: false, html: "" };
  return { found: true, html: investigationDetailPage(ctx, input) };
}
