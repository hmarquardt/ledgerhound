/**
 * "Attention required" — the merchant's queue of things only a person can settle.
 *
 * Each item answers, in order: what happened, why LedgerHound could not resolve it on its own,
 * what the investigator concluded, and what the merchant can do about it. Nothing here can be
 * resolved by the agent; the only mutating control is the human approval form on the
 * investigation page it links to.
 */

import { all } from "../db/d1.ts";
import { listExceptions, listInvoices, listPayments } from "../db/queries.ts";
import type { ExceptionRow, PaymentView } from "../db/rows.ts";
import type { Services } from "../worker/services.ts";
import { esc, statusPill, usd } from "./html.ts";
import { dispositionTone, prettyDisposition } from "./landing.ts";
import { layout } from "./layout.ts";

interface AttentionInvestigation {
  id: string;
  payment_id: string;
  signature: string | null;
  state: string;
  disposition: string | null;
  value_cents: number | null;
  proposal_state: string | null;
  proposal_amount_cents: number | null;
  invoice_number: string | null;
  finding_json: string | null;
  turns_used: number;
  tool_calls_used: number;
  price_calls_used: number;
  cost_micros: number;
  model: string | null;
}

interface ParsedFinding {
  summary?: string;
  uncertainty?: string;
  approvalReason?: string;
  facts?: Array<{ statement: string; evidenceRef: string }>;
}

function parseFinding(raw: string | null): ParsedFinding | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ParsedFinding;
  } catch {
    return null;
  }
}

const EXCEPTION_EXPLANATION: Record<string, { happened: string; why: string }> = {
  unidentified_payment: {
    happened: "A payment arrived that does not carry an invoice reference.",
    why: "LedgerHound never auto-allocates an anonymous payment: matching it to an invoice would be a guess, and a wrong guess moves real money.",
  },
  unsupported_mint: {
    happened: "A payment arrived in a token your policy does not accept.",
    why: "The asset has no agreed value, so it cannot be credited against a dollar invoice. Identity is the mint address, not the token's name.",
  },
  blocked_unpriced: {
    happened: "A payment could not be valued, so it cannot be reconciled.",
    why: "Without a price at the time of payment there is no defensible dollar amount, and inventing one would corrupt the books.",
  },
  overpayment: {
    happened: "A matched payment was larger than the invoice it settled.",
    why: "The surplus is recorded separately and needs a decision: refund, credit, or hold.",
  },
};

export async function attentionView(services: Services): Promise<string> {
  const merchant = await services.merchantPromise;
  const exceptions = await listExceptions(services.db, merchant.id);
  const payments = await listPayments(services.db, merchant.id, 200);
  const invoices = await listInvoices(services.db, merchant.id, 200);
  const rows = await all<AttentionInvestigation>(
    services.db,
    `SELECT i.id, i.payment_id, i.state, i.disposition, i.turns_used, i.tool_calls_used, i.price_calls_used,
            i.cost_micros, i.model, p.signature, p.value_cents, f.payload_json AS finding_json,
            pr.state AS proposal_state, pr.amount_cents AS proposal_amount_cents, inv.invoice_number
       FROM investigations i
       LEFT JOIN payments p ON p.id = i.payment_id
       LEFT JOIN findings f ON f.investigation_id = i.id
       LEFT JOIN proposals pr ON pr.investigation_id = i.id
       LEFT JOIN invoices inv ON inv.id = pr.invoice_id
      WHERE i.merchant_id = ?
      ORDER BY CASE WHEN i.state = 'awaiting_approval' THEN 0 WHEN i.state IN ('queued','investigating') THEN 1 ELSE 2 END,
               i.updated_at DESC
      LIMIT 40`,
    merchant.id,
  );

  const awaiting = rows.filter((row) => row.state === "awaiting_approval");
  const openExceptionIds = new Set(exceptions.map((exception) => exception.id));
  const investigatedPayments = new Set(rows.map((row) => row.payment_id));
  const uninvestigated = exceptions.filter((exception: ExceptionRow) => !investigatedPayments.has(exception.payment_id));
  const paymentById = new Map<string, PaymentView>(payments.map((payment) => [payment.id, payment]));

  const decisionCards = awaiting
    .map((row) => {
      const finding = parseFinding(row.finding_json);
      const payment = paymentById.get(row.payment_id);
      return `<li class="attn-item high">
        <div class="spread"><h3>${esc(row.invoice_number ? `Approve ${usd(row.proposal_amount_cents ?? 0)} for ${row.invoice_number}?` : "A recommendation needs your decision")}</h3><span class="pill ${dispositionTone(row.disposition ?? row.state)}">${esc(prettyDisposition(row.disposition ?? row.state))}</span></div>
        <p>${esc(finding?.summary ?? "The investigator recorded a recommendation.")}</p>
        ${finding?.approvalReason ? `<p class="note">Why it needs you: ${esc(finding.approvalReason)}</p>` : ""}
        <p class="note">Payment ${esc(payment ? usd(payment.value_cents ?? 0) : "unvalued")} · investigated by ${esc((row.model ?? "the model").split("/").pop() ?? "")} in ${row.turns_used} turns and ${row.tool_calls_used} tool calls${row.price_calls_used > 0 ? `, including ${row.price_calls_used} CoinGecko lookup(s)` : ""} · $${(row.cost_micros / 1_000_000).toFixed(4)}</p>
        <div class="actions"><a class="btn small" href="/app/investigations/${encodeURIComponent(row.id)}">Review the evidence and decide</a></div>
      </li>`;
    })
    .join("");

  const exceptionCards = uninvestigated
    .map((exception: ExceptionRow) => {
      const payment = paymentById.get(exception.payment_id);
      const reasonCodes = (() => {
        try {
          return (JSON.parse(exception.reason_codes_json) as string[]).join(", ");
        } catch {
          return "unknown";
        }
      })();
      const explanation = EXCEPTION_EXPLANATION[exception.kind] ?? {
        happened: `A ${exception.kind.replace(/_/g, " ")} exception was recorded.`,
        why: "The deterministic engine could not settle it without a decision.",
      };
      return `<li class="attn-item">
        <div class="spread"><h3>${esc(explanation.happened)}</h3><span class="pill info">${esc(exception.kind.replace(/_/g, " "))}</span></div>
        <p>${esc(explanation.why)}</p>
        <p class="note">${payment ? `${esc(usd(payment.value_cents ?? 0))} · ${esc(payment.signature.slice(0, 12))}…` : "payment unavailable"} · reason ${esc(reasonCodes)} · opened ${esc(exception.opened_at)}</p>
        <div class="actions"><a class="btn small secondary" href="/app/payments/${encodeURIComponent(exception.payment_id)}">See the payment</a></div>
      </li>`;
    })
    .join("");

  const nothing = awaiting.length === 0 && uninvestigated.length === 0;
  const html = layout({
    title: "Attention required",
    merchantName: merchant.display_name,
    network: services.settings.network,
    mode: "app",
    admin: true,
    active: "/app/attention",
    body: `<h1>Attention required</h1>
      <p class="lede">${nothing ? "Nothing is waiting on you." : `${awaiting.length} decision${awaiting.length === 1 ? "" : "s"} and ${uninvestigated.length} unresolved payment${uninvestigated.length === 1 ? "" : "s"} need a person.`}</p>
      ${awaiting.length > 0 ? `<h2>Decisions waiting for you</h2><ul class="attn-list">${decisionCards}</ul>` : ""}
      ${uninvestigated.length > 0 ? `<h2>Payments LedgerHound could not settle</h2><p class="note" style="margin-bottom:12px">These are open exceptions with no investigation yet, or whose investigation is still running.</p><ul class="attn-list">${exceptionCards}</ul>` : ""}
      ${nothing ? `<div class="card empty">Every payment is reconciled and every recommendation has been decided.</div>` : ""}
      <p class="note" style="margin-top:24px">LedgerHound will not move money on its own. Approving a recommendation writes an allocation and a journal entry; rejecting it records the refusal. Both are permanent records.</p>`,
  });
  void invoices;
  void openExceptionIds;
  return html;
}
