/**
 * The public demonstration.
 *
 * WHAT THIS IS: a read-only view over the same persisted rows the merchant workspace reads —
 * the same invoices, payments, valuations, exceptions, findings, investigation events,
 * market-evidence captures and auditable accounting journal. Nothing is re-enacted, re-ordered
 * or fabricated, and there is no public write path at all: every mutating route lives under
 * `/app` or `/api` behind the admin token.
 *
 * WHAT IT DELIBERATELY HIDES: customer names and emails, the merchant's admin token, RPC
 * credentials, internal lease and fingerprint state, raw RPC payloads, per-tool result blobs,
 * actionable payment requests to retired wallets, and the operator identity on a decision
 * (rendered as "the merchant").
 */

import { all } from "../db/d1.ts";
import {
  conservation,
  getEvidence,
  getInvoice,
  getPayment,
  listAllExceptions,
  listInvoices,
  listJournal,
  listPayments,
  listValuations,
} from "../db/queries.ts";
import type { ExceptionRow, InvoiceRow, JournalRow, PaymentView } from "../db/rows.ts";
import { explorerUrl, solscanUrl } from "../core/solana.ts";
import { esc, shortKey, statusPill, usd } from "./html.ts";
import { layout } from "./layout.ts";
import { DEVNET_DEMO_URL, MAINNET_DEMO_URL, dispositionTone, prettyDisposition } from "./landing.ts";
import {
  exceptionsPage,
  invoiceDetailPage,
  invoicesPage,
  investigationDetailPage,
  journalPage,
  paymentDetailPage,
  paymentsPage,
  sanitizePublicDetail,
} from "./pages.ts";
import type { PageContext } from "./pages.ts";
import { investigationsView, loadInvestigationDetail } from "./investigationViews.ts";
import type { Services } from "../worker/services.ts";
import type { Settings } from "../worker/settings.ts";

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
  readonly exceptions: readonly ExceptionRow[];
  readonly journalCount: number;
  readonly evidenceCount: number;
  readonly marketEvidenceCount: number;
  readonly marketEndpoints: ReadonlyArray<{ endpoint: string | null; sourceRef: string; asOfUnix: number | null; at: string }>;
  readonly conservation: Awaited<ReturnType<typeof conservation>>;
  readonly model: string;
}

export interface DemoPageOptions {
  readonly banner?: string;
  readonly originUrl?: string;
  readonly pathname?: string;
  readonly analyticsSiteId?: string | null;
  readonly indexable?: boolean;
}

const DEVNET_DOC = "https://github.com/hmarquardt/ledgerhound/blob/main/docs/PHASE_3_REPORT.md";
const MAINNET_DOC = "https://github.com/hmarquardt/ledgerhound/blob/main/docs/PHASE_4_MAINNET_REPORT.md";

/** Plain-English status notice shared by the demo bar and retired payment-request pages. */
export function demoNoticeText(settings: Settings): string {
  if (settings.network === "mainnet-beta") {
    if (settings.demoStatus === "completed_funds_recovered") {
      return "This is a completed historical Solana Mainnet demonstration. The demonstration funds have been recovered, payment requests are disabled, and the ledger is frozen in read-only mode.";
    }
    return "This is a completed historical Solana Mainnet demonstration. Payment requests are disabled and the ledger is frozen in read-only mode prior to owner-authorized fund recovery.";
  }
  if (settings.paymentRequestsDisabled) {
    return "This is a read-only Solana Devnet demonstration using test assets with no monetary value. Payment requests to the demonstration wallet are disabled.";
  }
  return "This is a read-only Solana Devnet demonstration using test assets with no monetary value. Nothing on these pages can change accounting state.";
}

/** The read-only public banner shown on every demonstration page. */
export function demoBanner(settings?: Settings): string {
  if (settings?.network === "mainnet-beta") {
    const recoveryPhrase =
      settings.demoStatus === "completed_funds_recovered"
        ? "demonstration funds have been recovered"
        : "ledger frozen prior to fund recovery";
    return `<div class="demo-bar"><div class="wrap"><strong>Completed historical Mainnet demonstration</strong><span>Solana Mainnet (genuine Circle USDC &amp; SOL) · payment requests disabled · ${recoveryPhrase} · read-only</span><a href="${MAINNET_DOC}">Mainnet report</a></div></div>`;
  }
  const paymentPhrase = settings?.paymentRequestsDisabled ? " · payment requests disabled" : "";
  return `<div class="demo-bar"><div class="wrap"><strong>Read-only demonstration</strong><span>Devnet only (no monetary value)${paymentPhrase} · no sign-in · nothing on these pages can change any accounting state</span><a href="${DEVNET_DOC}">What this proves</a></div></div>`;
}

export function demoPageContext(services: Services, options: DemoPageOptions = {}): PageContext {
  return {
    merchantName: services.settings.merchantName,
    network: services.settings.network,
    admin: false,
    walletAddress: services.settings.walletAddress,
    mode: "public",
    banner: options.banner ?? demoBanner(services.settings),
    originUrl: options.originUrl ?? services.settings.publicBaseUrl ?? undefined,
    pathname: options.pathname ?? "/demo",
    analyticsSiteId: options.analyticsSiteId ?? services.settings.cflabSiteId,
    indexable: options.indexable !== false,
  };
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
  const journalCount = await all<{ c: number }>(services.db, `SELECT COUNT(*) AS c FROM journal WHERE merchant_id = ?`, merchant.id);
  const marketRows = await all<{ endpoint: string | null; source_ref: string; as_of_unix: number | null; at: string }>(
    services.db,
    `SELECT endpoint, source_ref, as_of_unix, at FROM investigation_evidence
      WHERE kind IN ('market_price','market_quality') ORDER BY at DESC LIMIT 12`,
  );

  return {
    investigations,
    invoices: await listInvoices(services.db, merchant.id, 50),
    payments: await listPayments(services.db, merchant.id, 50),
    exceptions: await listAllExceptions(services.db, merchant.id, 50),
    journalCount: journalCount[0]?.c ?? 0,
    evidenceCount: evidenceCount[0]?.c ?? 0,
    marketEvidenceCount: marketRows.length,
    marketEndpoints: marketRows.map((row) => ({
      endpoint: row.endpoint,
      sourceRef: row.source_ref,
      asOfUnix: row.as_of_unix,
      at: row.at,
    })),
    conservation: await conservation(services.db, merchant.id),
    model: services.settings.openRouterModel,
  };
}

export function demoIndexPage(services: Services, ctx: PageContext, index: DemoIndex): string {
  const isMainnet = services.settings.network === "mainnet-beta";
  const awaiting = index.investigations.filter((item) => item.disposition === "awaiting_approval").length;
  const marketUsers = index.investigations.filter((item) => item.priceCalls > 0);
  const openExceptions = index.exceptions.filter((item) => item.status === "open").length;
  const resolvedExceptions = index.exceptions.filter((item) => item.status !== "open").length;
  const cons = index.conservation;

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
      (invoice) => `<tr>
        <td><a class="mono" href="/demo/invoices/${encodeURIComponent(invoice.id)}">${esc(invoice.invoice_number)}</a><div class="note">${esc(invoice.memo_label)}</div></td>
        <td class="num">${usd(invoice.amount_due_cents)}</td>
        <td class="num">${usd(invoice.paid_cents)}</td>
        <td class="num">${usd(Math.max(invoice.amount_due_cents - invoice.paid_cents, 0))}</td>
        <td>${statusPill(invoice.status)}</td>
      </tr>`,
    )
    .join("");

  const paymentRows = index.payments
    .map((payment) => {
      const explorer = explorerUrl(payment.network as "devnet" | "mainnet-beta", payment.signature);
      return `<tr>
        <td><a class="mono" href="/demo/payments/${encodeURIComponent(payment.id)}">${esc(shortKey(payment.signature, 8, 8))}</a><div class="note"><a href="${esc(explorer)}" rel="noreferrer noopener" target="_blank">Solana Explorer ↗</a></div></td>
        <td>${esc(payment.value_cents === null ? "not valued" : usd(payment.value_cents))}</td>
        <td class="mono note">${esc(shortKey(payment.mint, 8, 6))}</td>
        <td>${payment.invoice_number && payment.invoice_id ? `<a href="/demo/invoices/${encodeURIComponent(payment.invoice_id)}">${esc(payment.invoice_number)}</a>` : '<span class="note">unallocated</span>'}</td>
        <td>${statusPill(payment.state)}</td>
      </tr>`;
    })
    .join("");

  const marketRows = index.marketEndpoints
    .map(
      (row) => `<tr><td class="mono">${esc(row.sourceRef)}</td><td class="mono note">${esc(row.endpoint ?? "—")}</td><td class="note">${row.asOfUnix ? esc(new Date(row.asOfUnix * 1000).toISOString()) : "—"}</td><td class="note">${esc(row.at)}</td></tr>`,
    )
    .join("");

  const networkLede = isMainnet
    ? `Everything here happened on Solana Mainnet (mainnet-beta) using genuine Circle USDC and native SOL. These finalized transactions were verified against the chain, valued from recorded CoinGecko market data, reconciled by the deterministic engine, and investigated by ${esc(index.model)} — with an actual merchant approval recorded in the auditable journal.`
    : `Everything here happened on Solana Devnet. These are verified Devnet payments that were valued from recorded CoinGecko market data, reconciled by the deterministic engine, and investigated by ${esc(index.model)} — with the evidence it used.`;

  const statusCallout = isMainnet
    ? `<div class="banner info" style="margin-top:20px"><strong>Completed historical Mainnet demonstration.</strong> ${esc(demoNoticeText(services.settings))} <a href="${DEVNET_DEMO_URL}">Switch to the Devnet demonstration →</a></div>`
    : `<div class="banner info" style="margin-top:20px"><strong>Solana Devnet demonstration.</strong> ${esc(demoNoticeText(services.settings))} <a href="${MAINNET_DEMO_URL}">View the completed Mainnet demonstration (genuine Circle USDC &amp; SOL) →</a></div>`;

  const assetFootnote = isMainnet
    ? `Amounts above are real Solana Mainnet valuations in USD cents (genuine Circle USDC and historical CoinGecko SOL prices). Every signature links directly to an independent Solana Explorer record.`
    : `Amounts above are Devnet reference valuations of test assets that carry no monetary value. Every signature links directly to an independent Solana Explorer record.`;

  return layout({
    title: isMainnet ? "Mainnet demonstration" : "Live demonstration",
    description: isMainnet
      ? "Completed historical Solana Mainnet demonstration of LedgerHound: finalized Circle USDC & SOL payments, CoinGecko historical valuation, autonomous investigation, and merchant approval."
      : "Read-only demonstration of LedgerHound: real Devnet payments, real reconciliation, and genuine model-led investigations with their CoinGecko evidence.",
    merchantName: services.settings.merchantName,
    network: services.settings.network,
    mode: "public",
    admin: false,
    active: "/demo",
    banner: demoBanner(services.settings),
    originUrl: ctx.originUrl,
    pathname: "/demo",
    indexable: ctx.indexable === true,
    emitCanonical: true,
    analyticsSiteId: ctx.analyticsSiteId ?? null,
    body: `<p class="eyebrow">${isMainnet ? "Solana Mainnet (mainnet-beta) · completed historical archive" : "Solana Devnet · read-only demonstration"}</p>
      <h1 class="display">${isMainnet ? "The Mainnet demonstration" : "The demonstration"}</h1>
      <p class="lede">${networkLede}</p>
      ${statusCallout}

      <div class="proof-strip">
        <div class="proof"><div class="v">${index.payments.length}</div><div class="k">verified payments</div></div>
        <div class="proof"><div class="v">${index.investigations.length}</div><div class="k">investigations</div></div>
        <div class="proof"><div class="v">${marketUsers.length}</div><div class="k">that fetched market data</div></div>
        <div class="proof"><div class="v">${index.journalCount}</div><div class="k">journal entries</div></div>
      </div>

      <h2>Accounting totals and conservation</h2>
      <div class="grid">
        <div class="stat"><div class="k">Received &amp; valued</div><div class="v">${usd(cons.valuedCents)}</div><div class="sub">${cons.payments} verified payment(s)</div></div>
        <div class="stat"><div class="k">Allocated to invoices</div><div class="v">${usd(cons.allocatedCents)}</div><div class="sub">of ${usd(cons.invoicedCents)} invoiced</div></div>
        <div class="stat"><div class="k">Excess / overpayments</div><div class="v">${usd(cons.overpaymentCents)}</div><div class="sub">never absorbed into invoices</div></div>
        <div class="stat"><div class="k">Unallocated receipts</div><div class="v">${usd(cons.unallocatedCents)}</div><div class="sub">${openExceptions} open · ${resolvedExceptions} resolved exception(s)</div></div>
      </div>
      <div class="card" style="margin-top:14px">
        <div class="row" style="justify-content:space-between">
          <div><strong>Conservation check</strong><div class="note">valued = allocated + overpayment + unallocated</div></div>
          <div>${statusPill(cons.conservationOk ? "balanced" : "imbalance")} <span class="mono note">${usd(cons.allocatedCents)} + ${usd(cons.overpaymentCents)} + ${usd(cons.unallocatedCents)} = ${usd(cons.valuedCents)}</span></div>
        </div>
      </div>

      ${awaiting > 0 ? `<div class="banner" style="margin-top:20px"><strong>${awaiting}</strong> investigation(s) are waiting for a human decision. In the merchant workspace that is one button; in this read-only demonstration the decision is visible but not available, which is the point.</div>` : ""}

      <h2 id="investigations">Investigations you can read end to end</h2>
      <p class="note" style="margin-bottom:14px">Each timeline shows what triggered the case, the tools the model chose, any interrupted execution recovery, the CoinGecko evidence it gathered, the deterministic policy gate, and the merchant's decision. <a href="/demo/investigations">All investigations →</a></p>
      <div class="card tight"><div class="table-scroll"><table><thead><tr><th>Outcome</th><th>What the investigator concluded</th><th>Payment</th><th></th></tr></thead><tbody>${investigationRows || `<tr><td colspan="4" class="empty">No investigations recorded on this deployment yet.</td></tr>`}</tbody></table></div></div>

      <h2>Invoices</h2>
      <p class="note" style="margin-bottom:10px">Open any invoice to inspect applied payments and its retired historical reference. <a href="/demo/invoices">All invoices →</a></p>
      <div class="card tight"><div class="table-scroll"><table><thead><tr><th>Invoice</th><th class="num">Due</th><th class="num">Paid</th><th class="num">Outstanding</th><th>Status</th></tr></thead><tbody>${invoiceRows || `<tr><td colspan="5" class="empty">No invoices.</td></tr>`}</tbody></table></div></div>

      <h2>Payments</h2>
      <p class="note" style="margin-bottom:10px">Open any payment for its CoinGecko valuation evidence, raw payload digest and journal trail, or verify the signature directly on Solana Explorer. <a href="/demo/payments">All payments →</a></p>
      <div class="card tight"><div class="table-scroll"><table><thead><tr><th>Signature</th><th>Value</th><th>Asset</th><th>Invoice</th><th>State</th></tr></thead><tbody>${paymentRows || `<tr><td colspan="5" class="empty">No payments.</td></tr>`}</tbody></table></div></div>
      <p class="note">${assetFootnote}</p>

      <div class="grid two" style="margin-top:28px">
        <div class="card">
          <h3 style="margin-top:0">Exceptions and resolutions</h3>
          <p class="note" style="margin:0"><strong>${index.exceptions.length}</strong> recorded exception(s): ${openExceptions} open, ${resolvedExceptions} resolved. Every exception links directly to its payment evidence and autonomous investigation.</p>
          <div class="actions card-foot"><a class="btn secondary small" href="/demo/exceptions">Inspect exceptions →</a></div>
        </div>
        <div class="card">
          <h3 style="margin-top:0">Auditable accounting journal</h3>
          <p class="note" style="margin:0"><strong>${index.journalCount}</strong> append-only entries recording invoice creation, payment observation, CoinGecko valuation, reconciliation, exceptions and merchant approvals.</p>
          <div class="actions card-foot"><a class="btn secondary small" href="/demo/journal">Open journal →</a></div>
        </div>
      </div>

      <h2 id="evidence">Market evidence the investigator asked for</h2>
      ${marketRows ? `<div class="card tight"><div class="table-scroll"><table><thead><tr><th>Source</th><th>Endpoint</th><th>As of</th><th>Recorded</th></tr></thead><tbody>${marketRows}</tbody></table></div></div>` : `<div class="card empty">No investigation on this deployment has needed market data yet.</div>`}
      <p class="note">These rows are written by the investigation tools when the model chooses to call them. The full samples and payload digest are on the investigation page that produced them. Browsing these pages makes zero external API calls.</p>

      <h2 id="limits">What the agent can and cannot do</h2>
      <div class="grid two">
        <div class="card"><h3 style="margin-top:0">It can</h3><ul style="margin:0;padding-left:20px" class="note"><li>read the payment, the invoices, the chain evidence and market data</li><li>ask CoinGecko for historical prices and market quality when it judges that necessary</li><li>state what it found, what it could not establish, and what it recommends</li><li>record a recommendation for a human to approve</li></ul></div>
        <div class="card"><h3 style="margin-top:0">It cannot</h3><ul style="margin:0;padding-left:20px" class="note"><li>hold, move, sign or withdraw funds — it has no such tool or key</li><li>change an amount, an invoice or a journal entry</li><li>apply an allocation without a human identity</li><li>change the policy, the budgets or its own configuration</li></ul></div>
      </div>
      <p class="note" style="margin-top:18px">Every figure above is read from this deployment's persisted database at request time; nothing is invented and no visitor action can mutate state or trigger paid APIs.</p>`,
  });
}

export async function demoInvoicesView(services: Services, options: DemoPageOptions = {}): Promise<string> {
  const merchant = await services.merchantPromise;
  const ctx = demoPageContext(services, { ...options, pathname: "/demo/invoices" });
  return invoicesPage(ctx, await listInvoices(services.db, merchant.id, 100));
}

export async function demoInvoiceDetailView(
  services: Services,
  invoiceId: string,
  options: DemoPageOptions = {},
): Promise<{ found: boolean; html: string }> {
  const merchant = await services.merchantPromise;
  const invoice = await getInvoice(services.db, invoiceId);
  if (!invoice || invoice.merchant_id !== merchant.id) return { found: false, html: "" };
  const payments = (await listPayments(services.db, merchant.id, 200)).filter((p) => p.invoice_id === invoice.id);
  const ctx = demoPageContext(services, { ...options, pathname: options.pathname ?? `/demo/invoices/${encodeURIComponent(invoice.id)}` });
  return {
    found: true,
    html: invoiceDetailPage(ctx, {
      invoice,
      payments,
      payUrl: `/pay/${invoice.reference}`,
      solanaPayUri: "",
      qrPath: `/pay/${invoice.reference}/qr.svg`,
      // Public demo never renders actionable Solana Pay requests to demonstration wallets.
      paymentRequestsDisabled: true,
    }),
  };
}

export async function demoPaymentsView(services: Services, options: DemoPageOptions = {}): Promise<string> {
  const merchant = await services.merchantPromise;
  const ctx = demoPageContext(services, { ...options, pathname: "/demo/payments" });
  return paymentsPage(ctx, await listPayments(services.db, merchant.id, 100));
}

export async function demoPaymentDetailView(
  services: Services,
  paymentId: string,
  options: DemoPageOptions = {},
): Promise<{ found: boolean; html: string }> {
  const merchant = await services.merchantPromise;
  const payment = await getPayment(services.db, paymentId);
  if (!payment || payment.merchant_id !== merchant.id) return { found: false, html: "" };
  const exceptionRows = await all<ExceptionRow>(
    services.db,
    `SELECT * FROM exceptions WHERE payment_id = ? ORDER BY opened_at DESC LIMIT 1`,
    payment.id,
  );
  const invRows = await all<{ id: string }>(
    services.db,
    `SELECT id FROM investigations WHERE payment_id = ? ORDER BY updated_at DESC LIMIT 1`,
    payment.id,
  );
  const evidence = (await getEvidence(services.db, payment.evidence_id)) as
    | { payload_sha256: string; captured_at: string }
    | null;
  const journal = await all<JournalRow>(
    services.db,
    `SELECT * FROM journal WHERE entity_type = 'payment' AND entity_id = ? ORDER BY seq DESC LIMIT 20`,
    payment.id,
  );
  const ctx = demoPageContext(services, { ...options, pathname: options.pathname ?? `/demo/payments/${encodeURIComponent(payment.id)}` });
  return {
    found: true,
    html: paymentDetailPage(ctx, {
      payment,
      exception: exceptionRows[0] ?? null,
      investigationId: invRows[0]?.id ?? null,
      valuations: await listValuations(services.db, payment.id),
      journal,
      explorerUrl: explorerUrl(payment.network as "devnet" | "mainnet-beta", payment.signature),
      solscanUrl: solscanUrl(payment.network as "devnet" | "mainnet-beta", payment.signature),
      evidenceSha: evidence?.payload_sha256 ?? null,
      evidenceCapturedAt: evidence?.captured_at ?? null,
    }),
  };
}

export async function demoExceptionsView(services: Services, options: DemoPageOptions = {}): Promise<string> {
  const merchant = await services.merchantPromise;
  const exceptions = await listAllExceptions(services.db, merchant.id, 100);
  const payments = await listPayments(services.db, merchant.id, 200);
  const invRows = await all<{ id: string; exception_id: string }>(
    services.db,
    `SELECT id, exception_id FROM investigations WHERE merchant_id = ? ORDER BY updated_at DESC`,
    merchant.id,
  );
  const invByExc = new Map<string, string>();
  for (const row of invRows) {
    if (!invByExc.has(row.exception_id)) invByExc.set(row.exception_id, row.id);
  }
  const ctx = demoPageContext(services, { ...options, pathname: "/demo/exceptions" });
  return exceptionsPage(ctx, exceptions, payments, invByExc);
}

export async function demoInvestigationsView(services: Services, options: DemoPageOptions = {}): Promise<string> {
  const ctx = demoPageContext(services, { ...options, pathname: "/demo/investigations" });
  return investigationsView(services, ctx);
}

export async function demoJournalView(services: Services, options: DemoPageOptions = {}): Promise<string> {
  const merchant = await services.merchantPromise;
  const ctx = demoPageContext(services, { ...options, pathname: "/demo/journal" });
  return journalPage(ctx, await listJournal(services.db, merchant.id, 200));
}

/** The public investigation page: the same record as the workspace, minus the admin affordances. */
export async function demoInvestigationView(
  services: Services,
  investigationId: string,
  options: DemoPageOptions = {},
): Promise<{ found: boolean; html: string }> {
  const input = await loadInvestigationDetail(services, investigationId);
  if (!input) return { found: false, html: "" };
  const sanitizeOperator = (value: string): string => value.replace(/operator:[A-Za-z0-9_.-]+/g, "the merchant");
  const sanitizeDecider = (value: string | null): string | null =>
    value === null ? null : value === "policy:auto" ? "policy:auto" : "the merchant";
  const publicEvents = input.events.map((event) => ({
    ...event,
    summary: sanitizeOperator(event.summary),
    detailJson: sanitizePublicDetail(event.detailJson),
  }));
  // Re-identify the operator: a public reader needs to know a human decided, not who.
  const publicInput = input.proposal
    ? {
        ...input,
        events: publicEvents,
        proposal: {
          ...input.proposal,
          decidedBy: sanitizeDecider(input.proposal.decidedBy),
          decisions: input.proposal.decisions.map((decision) => ({
            ...decision,
            decidedBy: sanitizeDecider(decision.decidedBy) ?? "the merchant",
          })),
        },
        journalEntries: [],
      }
    : { ...input, events: publicEvents, journalEntries: [] };
  return { found: true, html: investigationDetailPage(demoPageContext(services, options), publicInput) };
}
