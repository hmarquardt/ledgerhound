/**
 * The public demonstration.
 *
 * WHAT THIS IS: a read-only view over the same persisted rows the merchant workspace reads —
 * the same payments, the same findings, the same investigation events, the same market-evidence
 * captures. Nothing is re-enacted, re-ordered or prettified, and there is no public write path at
 * all: every mutating route lives under `/app` or `/api` behind the admin token.
 *
 * WHAT IT DELIBERATELY HIDES: customer names and emails, the merchant's admin token, internal
 * lease and fingerprint state, raw RPC payloads, per-tool result blobs and the operator identity
 * on a decision (rendered as "the merchant"). Evidence being available to the application is not
 * a reason to publish all of it.
 */

import { all } from "../db/d1.ts";
import { conservation, listInvoices, listPayments } from "../db/queries.ts";
import type { InvoiceRow, PaymentView } from "../db/rows.ts";
import { esc, shortKey, statusPill, usd } from "./html.ts";
import { layout } from "./layout.ts";
import { dispositionTone, prettyDisposition } from "./landing.ts";
import { investigationDetailPage } from "./pages.ts";
import type { PageContext } from "./pages.ts";
import { loadInvestigationDetail } from "./investigationViews.ts";
import type { Services } from "../worker/services.ts";

export interface DemoInvestigation {
  readonly id: string;
  readonly signature: string | null;
  readonly state: string;
  readonly disposition: string | null;
  readonly model: string | null;
  readonly turns: number;
  readonly toolCalls: number;
  readonly priceCalls: number;
  readonly costMicros: number;
  readonly summary: string | null;
  readonly valueCents: number | null;
  readonly exceptionKind: string | null;
}

export interface DemoIndex {
  readonly investigations: readonly DemoInvestigation[];
  readonly invoices: readonly InvoiceRow[];
  readonly payments: readonly PaymentView[];
  readonly evidenceCount: number;
  readonly marketEvidenceCount: number;
  readonly marketEndpoints: ReadonlyArray<{ endpoint: string | null; sourceRef: string; asOfUnix: number | null; at: string }>;
  readonly conservation: Awaited<ReturnType<typeof conservation>>;
  readonly model: string;
}

export async function loadDemoIndex(services: Services): Promise<DemoIndex> {
  const merchant = await services.merchantPromise;
  const rows = await all<{
    id: string;
    state: string;
    disposition: string | null;
    model: string | null;
    turns_used: number;
    tool_calls_used: number;
    price_calls_used: number;
    cost_micros: number;
    signature: string | null;
    value_cents: number | null;
    exception_kind: string | null;
    payload_json: string | null;
  }>(
    services.db,
    `SELECT i.id, i.state, i.disposition, i.model, i.turns_used, i.tool_calls_used, i.price_calls_used,
            i.cost_micros, p.signature, p.value_cents, e.kind AS exception_kind, f.payload_json
       FROM investigations i
       LEFT JOIN payments p ON p.id = i.payment_id
       LEFT JOIN exceptions e ON e.id = i.exception_id
       LEFT JOIN findings f ON f.investigation_id = i.id
      WHERE i.merchant_id = ?
      ORDER BY CASE i.state WHEN 'awaiting_approval' THEN 0 ELSE 1 END, i.updated_at DESC
      LIMIT 24`,
    merchant.id,
  );

  const investigations: DemoInvestigation[] = rows.map((row) => {
    let summary: string | null = null;
    if (row.payload_json) {
      try {
        summary = (JSON.parse(row.payload_json) as { summary?: string }).summary ?? null;
      } catch {
        summary = null;
      }
    }
    return {
      id: row.id,
      signature: row.signature,
      state: row.state,
      disposition: row.disposition,
      model: row.model,
      turns: row.turns_used,
      toolCalls: row.tool_calls_used,
      priceCalls: row.price_calls_used,
      costMicros: row.cost_micros,
      summary,
      valueCents: row.value_cents,
      exceptionKind: row.exception_kind,
    };
  });

  const evidenceCount = await all<{ c: number }>(services.db, `SELECT COUNT(*) AS c FROM investigation_evidence`);
  const marketRows = await all<{ endpoint: string | null; source_ref: string; as_of_unix: number | null; at: string }>(
    services.db,
    `SELECT endpoint, source_ref, as_of_unix, at FROM investigation_evidence
      WHERE kind IN ('market_price','market_quality') ORDER BY at DESC LIMIT 12`,
  );

  return {
    investigations,
    invoices: await listInvoices(services.db, merchant.id, 50),
    payments: await listPayments(services.db, merchant.id, 50),
    evidenceCount: evidenceCount[0]?.c ?? 0,
    marketEvidenceCount: marketRows.length,
    marketEndpoints: marketRows.map((row) => ({ endpoint: row.endpoint, sourceRef: row.source_ref, asOfUnix: row.as_of_unix, at: row.at })),
    conservation: await conservation(services.db, merchant.id),
    model: services.settings.openRouterModel,
  };
}

/** The read-only public banner shown on every demonstration page. */
export function demoBanner(): string {
  return `<div class="demo-bar"><div class="wrap"><strong>Read-only demonstration</strong><span>Devnet only · no sign-in · nothing on these pages can change any accounting state</span><a href="${REPO_DOC}">What this proves</a></div></div>`;
}

const REPO_DOC = "https://github.com/hmarquardt/ledgerhound/blob/main/docs/PHASE_3_REPORT.md";

export function demoPageContext(
  services: Services,
  options: { banner?: string; originUrl?: string; pathname?: string; analyticsSiteId?: string | null; indexable?: boolean } = {},
): PageContext {
  return {
    merchantName: services.settings.merchantName,
    network: services.settings.network,
    admin: false,
    walletAddress: services.settings.walletAddress,
    mode: "public",
    banner: options.banner ?? demoBanner(),
    originUrl: options.originUrl ?? services.settings.publicBaseUrl ?? undefined,
    pathname: options.pathname ?? "/demo",
    analyticsSiteId: options.analyticsSiteId ?? services.settings.cflabSiteId,
    indexable: options.indexable !== false,
  };
}

export function demoIndexPage(services: Services, ctx: PageContext, index: DemoIndex): string {
  const awaiting = index.investigations.filter((item) => item.disposition === "awaiting_approval").length;
  const marketUsers = index.investigations.filter((item) => item.priceCalls > 0);

  const investigationRows = index.investigations
    .map((item) => {
      const disposition = item.disposition ?? item.state;
      return `<tr>
        <td><span class="pill ${dispositionTone(disposition)}">${esc(prettyDisposition(disposition))}</span><div class="note">${esc((item.exceptionKind ?? "exception").replace(/_/g, " "))}</div></td>
        <td>${esc(item.summary ? `${item.summary.slice(0, 150)}${item.summary.length > 150 ? "…" : ""}` : "Investigation in progress")}
          <div class="note">${esc(item.model ?? "no model recorded")} · ${item.turns} turn(s) · ${item.toolCalls} tool call(s)${item.priceCalls > 0 ? ` · <strong>${item.priceCalls} CoinGecko call(s)</strong>` : ""} · $${(item.costMicros / 1_000_000).toFixed(4)}</div></td>
        <td class="mono note">${esc(item.signature ? shortKey(item.signature, 6, 6) : "—")}</td>
        <td><a class="btn secondary small" href="/demo/investigations/${encodeURIComponent(item.id)}">Open timeline</a></td>
      </tr>`;
    })
    .join("");

  const invoiceRows = index.invoices
    .map(
      (invoice) => `<tr><td class="mono">${esc(invoice.invoice_number)}</td><td class="num">${usd(invoice.amount_due_cents)}</td><td class="num">${usd(invoice.paid_cents)}</td><td class="num">${usd(Math.max(invoice.amount_due_cents - invoice.paid_cents, 0))}</td><td>${statusPill(invoice.status)}</td></tr>`,
    )
    .join("");

  const paymentRows = index.payments
    .map(
      (payment) => `<tr><td class="mono">${esc(shortKey(payment.signature, 8, 8))}</td><td>${esc(payment.value_cents === null ? "not valued" : usd(payment.value_cents))}</td><td class="note">${esc(payment.mint)}</td><td>${statusPill(payment.state)}</td></tr>`,
    )
    .join("");

  const marketRows = index.marketEndpoints
    .map(
      (row) => `<tr><td class="mono">${esc(row.sourceRef)}</td><td class="mono note">${esc(row.endpoint ?? "—")}</td><td class="note">${row.asOfUnix ? esc(new Date(row.asOfUnix * 1000).toISOString()) : "—"}</td><td class="note">${esc(row.at)}</td></tr>`,
    )
    .join("");

  return layout({
    title: "Live demonstration",
    description:
      "Read-only demonstration of LedgerHound: real Devnet payments, real reconciliation, and genuine model-led investigations with their CoinGecko evidence.",
    merchantName: services.settings.merchantName,
    network: services.settings.network,
    mode: "public",
    admin: false,
    active: "/demo",
    banner: demoBanner(),
    originUrl: ctx.originUrl,
    pathname: "/demo",
    indexable: ctx.indexable === true,
    emitCanonical: true,
    analyticsSiteId: ctx.analyticsSiteId ?? null,
    body: `<h1 class="display">The demonstration</h1>
      <p class="lede">Everything here happened. These are Devnet payments that were verified against the chain, valued from recorded market data, reconciled by the engine, and investigated by ${esc(index.model)} — with the evidence it used.</p>

      <div class="proof-strip">
        <div class="proof"><div class="v">${index.payments.length}</div><div class="k">verified payments</div></div>
        <div class="proof"><div class="v">${index.investigations.length}</div><div class="k">investigations</div></div>
        <div class="proof"><div class="v">${marketUsers.length}</div><div class="k">that fetched market data</div></div>
        <div class="proof"><div class="v">${index.evidenceCount}</div><div class="k">evidence records</div></div>
      </div>
      ${awaiting > 0 ? `<div class="banner" style="margin-top:20px"><strong>${awaiting}</strong> investigation(s) are waiting for a human decision. In the merchant workspace that is one button; in this read-only demonstration the decision is visible but not available, which is the point.</div>` : ""}

      <h2 id="investigations">Investigations you can read end to end</h2>
      <p class="note" style="margin-bottom:14px">Each timeline shows what triggered the case, the tools the model chose, the evidence it gathered (including any CoinGecko lookups), what it concluded, what stayed uncertain, and what happened next.</p>
      <div class="card tight"><div class="table-scroll"><table><thead><tr><th>Outcome</th><th>What the investigator concluded</th><th>Payment</th><th></th></tr></thead><tbody>${investigationRows || `<tr><td colspan="4" class="empty">No investigations recorded on this deployment yet.</td></tr>`}</tbody></table></div></div>

      <h2>Invoices</h2>
      <div class="card tight"><div class="table-scroll"><table><thead><tr><th>Invoice</th><th class="num">Due</th><th class="num">Paid</th><th class="num">Outstanding</th><th>Status</th></tr></thead><tbody>${invoiceRows || `<tr><td colspan="5" class="empty">No invoices.</td></tr>`}</tbody></table></div></div>

      <h2>Payments</h2>
      <div class="card tight"><div class="table-scroll"><table><thead><tr><th>Signature</th><th>Value</th><th>Asset</th><th>State</th></tr></thead><tbody>${paymentRows || `<tr><td colspan="4" class="empty">No payments.</td></tr>`}</tbody></table></div></div>
      <p class="note">Amounts are ${esc(services.settings.network)} reference valuations of assets that carry no monetary value. Every signature can be checked independently on a Solana explorer.</p>

      <h2 id="evidence">Market evidence the investigator asked for</h2>
      ${marketRows ? `<div class="card tight"><div class="table-scroll"><table><thead><tr><th>Source</th><th>Endpoint</th><th>As of</th><th>Recorded</th></tr></thead><tbody>${marketRows}</tbody></table></div></div>` : `<div class="card empty">No investigation on this deployment has needed market data yet.</div>`}
      <p class="note">These rows are written by the investigation tools when the model chooses to call them. The full samples and the payload digest are on the investigation page that produced them.</p>

      <h2 id="limits">What the agent can and cannot do</h2>
      <div class="grid two">
        <div class="card"><h3 style="margin-top:0">It can</h3><ul style="margin:0;padding-left:20px" class="note"><li>read the payment, the invoices, the chain evidence and market data</li><li>ask CoinGecko for historical prices and market quality when it judges that necessary</li><li>state what it found, what it could not establish, and what it recommends</li><li>record a recommendation for a human to approve</li></ul></div>
        <div class="card"><h3 style="margin-top:0">It cannot</h3><ul style="margin:0;padding-left:20px" class="note"><li>hold, move, sign or withdraw funds — it has no such tool or key</li><li>change an amount, an invoice or a journal entry</li><li>apply an allocation without a human identity</li><li>change the policy, the budgets or its own configuration</li></ul></div>
      </div>
      <p class="note" style="margin-top:18px">Static counts above are read from this deployment's database at request time; they are not marketing figures.</p>`,
  });
}

/** The public investigation page: the same record as the workspace, minus the admin affordances. */
export async function demoInvestigationView(
  services: Services,
  investigationId: string,
  options: { originUrl?: string; pathname?: string; analyticsSiteId?: string | null; indexable?: boolean } = {},
): Promise<{ found: boolean; html: string }> {
  const input = await loadInvestigationDetail(services, investigationId);
  if (!input) return { found: false, html: "" };
  // Re-identify the operator: a public reader needs to know a human decided, not who.
  const publicInput = input.proposal
    ? {
        ...input,
        proposal: {
          ...input.proposal,
          decidedBy: input.proposal.decidedBy ? "the merchant" : null,
          decisions: input.proposal.decisions.map((decision) => ({ ...decision, decidedBy: "the merchant" })),
        },
        journalEntries: [],
      }
    : { ...input, journalEntries: [] };
  return { found: true, html: investigationDetailPage(demoPageContext(services, options), publicInput) };
}
