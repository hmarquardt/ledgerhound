/** Server-rendered pages for the Phase 1 workflow. */

import type { ExceptionRow, InvoiceRow, JournalRow, PaymentView } from "../db/rows.ts";
import { redactSecretsInText } from "../core/redact.ts";
import { FAVICON_DATA_URI } from "./brand.ts";
import { esc, isoTime, shortKey, statusPill, usd } from "./html.ts";
import { layout, minimalLayout } from "./layout.ts";
import { dispositionTone, prettyDisposition } from "./landing.ts";

export interface PageContext {
  readonly merchantName: string;
  readonly network: string;
  readonly admin: boolean;
  readonly walletAddress: string;
  /** Which shell to render: the merchant workspace, or the public site. */
  readonly mode?: "public" | "app";
  /** Optional notice under the header (public demonstration banner). */
  readonly banner?: string;
  /** Canonical origin for absolute URLs (og:image, canonical, twitter:image). */
  readonly originUrl?: string;
  /** Canonical path for this page, without query or fragment. */
  readonly pathname?: string;
  /** Indexable public page: canonical link, index directive, analytics. */
  readonly indexable?: boolean;
  /** CFLab Site ID, or null when no Site is registered for this deployment. */
  readonly analyticsSiteId?: string | null;
}

function shell(ctx: PageContext, title: string, active: string, body: string, description?: string): string {
  return layout({
    title,
    merchantName: ctx.merchantName,
    network: ctx.network,
    active,
    admin: ctx.admin,
    mode: ctx.mode ?? "app",
    banner: ctx.banner,
    description,
    originUrl: ctx.originUrl,
    pathname: ctx.pathname,
    indexable: ctx.indexable === true,
    analyticsSiteId: ctx.analyticsSiteId ?? null,
    body,
  });
}

export interface OverviewInput {
  readonly stats: {
    readonly invoices: number;
    readonly open: number;
    readonly paid: number;
    readonly payments: number;
    readonly exceptions: number;
    readonly valuedCents: number;
    readonly allocatedCents: number;
    readonly unallocatedCents: number;
    readonly overpaymentCents: number;
    readonly invoicedCents: number;
    readonly paidCents: number;
    readonly conservationOk: boolean;
  };
  readonly invoices: InvoiceRow[];
  readonly payments: PaymentView[];
  readonly exceptions: ExceptionRow[];
  readonly investigations: ReadonlyArray<{
    readonly id: string;
    readonly state: string;
    readonly disposition: string | null;
    readonly summary: string | null;
    readonly model: string | null;
    readonly turns: number;
    readonly toolCalls: number;
    readonly priceCalls: number;
    readonly costMicros: number;
  }>;
  readonly actions: ReadonlyArray<{ readonly title: string; readonly detail: string; readonly href: string; readonly cta: string }>;
  readonly lastRun: { id: string; state: string; started_at: string; stats_json: string | null } | null;
  readonly usingTestToken: boolean;
  readonly network: string;
}

/**
 * The merchant's home page.
 *
 * It answers five questions in the order a business owner asks them: how much am I owed, what has
 * been paid, what needs my attention, what has the investigator found, and what do I do next.
 * Unallocated receipts and genuine overpayments are counted separately — adding them together
 * would hide the difference between "someone paid us and we don't know what for" and "someone paid
 * too much".
 */
export function overviewPage(ctx: PageContext, input: OverviewInput): string {
  const outstanding = Math.max(input.stats.invoicedCents - input.stats.paidCents, 0);
  const actionList = input.actions.length
    ? `<ul class="attn-list">${input.actions
        .map(
          (action) => `<li class="attn-item high"><h3>${esc(action.title)}</h3><p>${esc(action.detail)}</p><div class="actions"><a class="btn small" href="${esc(action.href)}">${esc(action.cta)}</a></div></li>`,
        )
        .join("")}</ul>`
    : `<div class="card empty">Nothing needs your attention. Reconciliations are up to date.</div>`;

  const investigatorRows = input.investigations.length
    ? `<div class="table-scroll"><table><thead><tr><th>Outcome</th><th>What the investigator concluded</th><th>Work</th></tr></thead><tbody>${input.investigations
        .map(
          (item) => `<tr>
            <td><span class="pill ${dispositionTone(item.disposition ?? item.state)}">${esc(prettyDisposition(item.disposition ?? item.state))}</span></td>
            <td><a href="/app/investigations/${encodeURIComponent(item.id)}">${esc((item.summary ?? "Investigation in progress").slice(0, 130))}${(item.summary ?? "").length > 130 ? "…" : ""}</a></td>
            <td class="note">${item.turns} turn(s) · ${item.toolCalls} tool(s)${item.priceCalls > 0 ? ` · ${item.priceCalls} CoinGecko` : ""} · $${(item.costMicros / 1_000_000).toFixed(4)}</td>
          </tr>`,
        )
        .join("")}</tbody></table></div>`
    : `<div class="empty">No investigations yet. One is opened automatically when a payment needs explaining.</div>`;

  const runSummary = input.lastRun
    ? `<div class="kv"><dt>Last run</dt><dd>${statusPill(input.lastRun.state)} <span class="note">${esc(input.lastRun.started_at)}</span></dd><dt>Stages</dt><dd class="mono note" style="white-space:pre-wrap">${esc(prettyStats(input.lastRun.stats_json))}</dd></div>`
    : `<p class="note" style="margin:0">No ingestion run recorded yet.</p>`;

  return shell(
    ctx,
    "Overview",
    "/app",
    `<h1>${outstanding > 0 ? `You are owed ${usd(outstanding)}` : "Nothing outstanding"}</h1>
     <p class="lede">${input.stats.open > 0 ? `${input.stats.open} invoice${input.stats.open === 1 ? "" : "s"} still open. ` : ""}Payments arrive in your own wallet; LedgerHound verifies them, values them and reconciles them against your invoices.</p>
     ${input.usingTestToken ? `<div class="banner"><strong>Demonstration assets.</strong> This deployment accepts a self-issued ${esc(input.network)} test token. It is not USDC and carries no monetary value.</div>` : ""}

     <div class="grid">
       <div class="stat"><div class="k">Outstanding</div><div class="v">${usd(outstanding)}</div><div class="sub">${input.stats.open} open invoice${input.stats.open === 1 ? "" : "s"} of ${input.stats.invoices}</div></div>
       <div class="stat"><div class="k">Received &amp; reconciled</div><div class="v">${usd(input.stats.allocatedCents)}</div><div class="sub">of ${usd(input.stats.valuedCents)} valued</div></div>
       <div class="stat${input.stats.exceptions > 0 ? " attn" : ""}"><div class="k">Needs your decision</div><div class="v">${input.stats.exceptions}</div><div class="sub">unresolved exception${input.stats.exceptions === 1 ? "" : "s"}</div></div>
       <div class="stat"><div class="k">Unallocated receipts</div><div class="v">${usd(input.stats.unallocatedCents)}</div><div class="sub">paid, not yet matched to an invoice</div></div>
       <div class="stat"><div class="k">Overpayments</div><div class="v">${usd(input.stats.overpaymentCents)}</div><div class="sub">above what the invoice asked for</div></div>
     </div>
     <p class="note">Unallocated receipts and overpayments are counted separately on purpose: one is money we cannot yet attribute, the other is money we can attribute and that exceeded the invoice.</p>

     <h2>What needs you</h2>
     ${actionList}

     <h2>What the investigator found</h2>
     <div class="card tight">${investigatorRows}</div>
     <p class="note"><a href="/app/investigations">All investigations →</a></p>

     <h2>Recent payments</h2>
     ${paymentTable(input.payments.slice(0, 6))}
     <p class="note"><a href="/app/payments">All payments →</a></p>

     <h2>Recent invoices</h2>
     ${invoiceTable(input.invoices.slice(0, 6))}
     <p class="note"><a href="/app/invoices">All invoices →</a></p>

     <details class="disclosure" style="margin-top:24px"><summary>Ingestion and accounting checks</summary><div class="body">
       <div class="row" style="justify-content:space-between;margin-bottom:12px">
         <div><strong>Conservation</strong><div class="note">valued = allocated + unallocated + overpayment</div></div>
         <div>${statusPill(input.stats.conservationOk ? "balanced" : "imbalance")} <span class="mono note">${usd(input.stats.allocatedCents)} + ${usd(input.stats.unallocatedCents)} + ${usd(input.stats.overpaymentCents)} = ${usd(input.stats.valuedCents)}</span></div>
       </div>
       ${ctx.admin ? `<form method="post" action="/api/ingest" style="margin-bottom:14px"><button type="submit" class="secondary small">Run ingestion now</button><span class="note" style="margin-left:10px">Discovers new payments from the chain. Also runs on a schedule.</span></form>` : ""}
       ${runSummary}
     </div></details>`,
  );
}

/** Renders run stats as one readable line per stage instead of a JSON dump. */
function prettyStats(statsJson: string | null): string {
  if (!statsJson) return "—";
  try {
    const stats = JSON.parse(statsJson) as Record<string, unknown>;
    const NEWLINE = String.fromCharCode(10);
    const lines: string[] = [];
    const stage = (label: string, key: string, fields: string[]) => {
      const value = stats[key];
      if (!value || typeof value !== "object") return;
      const record = value as Record<string, unknown>;
      const parts = fields
        .filter((field) => record[field] !== undefined)
        .map((field) => `${field.replace(/([A-Z])/g, " $1").toLowerCase()}: ${String(record[field])}`);
      const errors = Array.isArray(record.errors) ? record.errors.length : 0;
      lines.push(`${label} — ${parts.join(" · ")}${errors > 0 ? ` · errors: ${errors}` : ""}`);
    };
    stage("Discovery", "discovery", ["addressesPolled", "signaturesSeen", "cursorsAdvanced", "cursorsHeld"]);
    stage("Verification", "verification", ["attempted", "fetched", "paymentsRecorded", "unavailable", "failed", "ignored"]);
    stage("Valuation", "valuation", ["attempted", "valued", "blocked", "priceCalls"]);
    stage("Reconciliation", "reconciliation", ["attempted", "applied", "exceptions", "duplicates"]);
    const budget = stats.budget as Record<string, unknown> | undefined;
    if (budget) lines.push(`Budget — rpc calls: ${String(budget.rpcCalls)} · price calls: ${String(budget.priceCalls)}`);
    if (Array.isArray(stats.notes) && stats.notes.length > 0) lines.push(`Notes — ${stats.notes.join("; ")}`);
    return lines.join(NEWLINE);
  } catch {
    return statsJson;
  }
}

function basePath(ctx: PageContext): string {
  return (ctx.mode ?? "app") === "public" ? "/demo" : "/app";
}

/** Redacts operator identifiers and any credential-like strings before public rendering. */
export function sanitizePublicDetail(detailJson: string): string {
  try {
    const parsed = JSON.parse(detailJson) as unknown;
    const scrub = (value: unknown): unknown => {
      if (typeof value === "string") {
        if (value.startsWith("operator:")) return "the merchant";
        return redactSecretsInText(value);
      }
      if (Array.isArray(value)) return value.map(scrub);
      if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
          out[key] = key === "decidedBy" && typeof item === "string" && item !== "policy:auto" ? "the merchant" : scrub(item);
        }
        return out;
      }
      return value;
    };
    return redactSecretsInText(JSON.stringify(scrub(parsed)));
  } catch {
    return redactSecretsInText(detailJson).replace(/operator:[A-Za-z0-9 _.-]+/g, "the merchant");
  }
}

function formatPriceMicros(raw: unknown): string {
  if (raw === null || raw === undefined || raw === "") return "—";
  const num = Number(raw);
  if (!Number.isFinite(num)) return String(raw);
  return `$${(num / 1_000_000).toFixed(4)}`;
}

export function invoiceTable(invoices: readonly InvoiceRow[], base = "/app"): string {
  if (invoices.length === 0) return `<div class="card empty">No invoices yet.</div>`;
  return `<div class="card" style="padding:0"><div class="table-scroll"><table>
    <thead><tr><th>Invoice</th><th>Status</th><th>Due</th><th>Paid</th><th>Outstanding</th><th>Issued</th></tr></thead>
    <tbody>${invoices
      .map((invoice) => {
        const outstanding = Math.max(invoice.amount_due_cents - invoice.paid_cents, 0);
        return `<tr>
          <td><a href="${base}/invoices/${encodeURIComponent(invoice.id)}">${esc(invoice.invoice_number)}</a><div class="note">${esc(invoice.memo_label)}</div></td>
          <td>${statusPill(invoice.status)}</td>
          <td>${usd(invoice.amount_due_cents)}</td>
          <td>${usd(invoice.paid_cents)}${invoice.tolerance_applied_cents > 0 ? `<div class="note">${usd(invoice.tolerance_applied_cents)} tolerance</div>` : ""}</td>
          <td>${usd(outstanding)}</td>
          <td class="note">${esc(invoice.issued_at.slice(0, 10))}</td>
        </tr>`;
      })
      .join("")}</tbody></table></div></div>`;
}

export function paymentTable(payments: readonly PaymentView[], base = "/app"): string {
  if (payments.length === 0) return `<div class="card empty">No payments discovered yet.</div>`;
  return `<div class="card" style="padding:0"><div class="table-scroll"><table>
    <thead><tr><th>Signature</th><th>Asset</th><th>Amount</th><th>Value</th><th>State</th><th>Invoice</th></tr></thead>
    <tbody>${payments
      .map(
        (payment) => `<tr>
        <td><a href="${base}/payments/${encodeURIComponent(payment.id)}" class="mono">${esc(shortKey(payment.signature, 8, 8))}</a><div class="note">slot ${payment.slot} · ${esc(isoTime(payment.block_time))}</div></td>
        <td class="mono">${esc(shortKey(payment.mint, 8, 6))}</td>
        <td class="mono">${esc(payment.amount_minor)}<div class="note">${payment.mint_decimals} dp</div></td>
        <td>${usd(payment.value_cents)}</td>
        <td>${statusPill(payment.state)}</td>
        <td>${payment.invoice_number && payment.invoice_id ? `<a href="${base}/invoices/${encodeURIComponent(payment.invoice_id)}">${esc(payment.invoice_number)}</a>` : payment.invoice_number ? esc(payment.invoice_number) : '<span class="note">unallocated</span>'}</td>
      </tr>`,
      )
      .join("")}</tbody></table></div></div>`;
}

export function invoicesPage(ctx: PageContext, invoices: readonly InvoiceRow[]): string {
  const base = basePath(ctx);
  return shell(
    ctx,
    "Invoices",
    `${base}/invoices`,
    `<div class="row" style="justify-content:space-between;align-items:flex-end">
       <div><h1>Invoices</h1><p class="lede">USD amounts, paid in crypto directly to the merchant's own wallet.</p></div>
       ${ctx.admin ? `<a href="/app/invoices/new"><button type="button">New invoice</button></a>` : ""}
     </div>
     ${invoiceTable(invoices, base)}`,
  );
}

export function newInvoicePage(ctx: PageContext, input: { acceptedMints: readonly string[]; defaultToleranceCents: number; nextNumber: string; error?: string }): string {
  return shell(
    ctx,
    "New invoice",
    "/app/invoices",
    `<h1>New invoice</h1>
     <p class="lede">LedgerHound creates a unique Solana Pay reference so the payment can be matched automatically.</p>
     ${input.error ? `<div class="banner">${esc(input.error)}</div>` : ""}
     <form method="post" action="/app/invoices" class="card">
       <label for="invoiceNumber">Invoice number</label>
       <input id="invoiceNumber" name="invoiceNumber" value="${esc(input.nextNumber)}" required maxlength="40">
       <label for="amount">Amount due (USD)</label>
       <input id="amount" name="amount" placeholder="1250.75" required pattern="[0-9]+(\.[0-9]{1,2})?" inputmode="decimal">
       <label for="memoLabel">Description</label>
       <input id="memoLabel" name="memoLabel" placeholder="Brand identity sprint" required maxlength="120">
       <label for="dueAt">Due date (optional)</label>
       <input id="dueAt" name="dueAt" type="date">
       <label for="acceptedMints">Accept</label>
       <select id="acceptedMints" name="acceptedMints">
         ${input.acceptedMints.map((mint) => `<option value="${esc(mint)}">${esc(mint)}</option>`).join("")}
       </select>
       <label for="tolerance">Settlement tolerance (cents)</label>
       <input id="tolerance" name="toleranceCents" value="${input.defaultToleranceCents}" inputmode="numeric" pattern="[0-9]+">
       <p class="note">A shortfall up to this amount is accepted as settlement. It is recorded separately and never changes the amount received.</p>
       <div style="margin-top:18px"><button type="submit">Create invoice</button></div>
     </form>`,
  );
}

export function invoiceDetailPage(
  ctx: PageContext,
  input: {
    invoice: InvoiceRow;
    payments: readonly PaymentView[];
    payUrl: string;
    solanaPayUri: string;
    qrPath: string;
    paymentRequestsDisabled?: boolean;
  },
): string {
  const base = basePath(ctx);
  const outstanding = Math.max(input.invoice.amount_due_cents - input.invoice.paid_cents, 0);
  const disabled = input.paymentRequestsDisabled === true;
  const paymentRequestCard = disabled
    ? `<div class="card">
        <h2 style="margin-top:0">Payment request disabled</h2>
        <div class="banner info" style="margin-top:10px">Actionable Solana Pay QR codes and payment URIs are disabled for this completed demonstration so funds are never sent to a retired demonstration wallet.</div>
        <dl class="kv">
          <dt>Historical reference</dt><dd class="mono">${esc(input.invoice.reference)}</dd>
          <dt>Accepted assets</dt><dd class="mono">${esc((JSON.parse(input.invoice.accepted_mints_json) as string[]).join(", "))}</dd>
        </dl>
      </div>`
    : `<div class="card">
        <h2 style="margin-top:0">Payment request</h2>
        <div class="row" style="align-items:flex-start;gap:24px">
          <div style="background:#fff;padding:8px;border:1px solid var(--line);border-radius:8px"><img src="${esc(input.qrPath)}" alt="Solana Pay QR code" width="170" height="170"></div>
          <div style="flex:1;min-width:260px">
            <dl class="kv">
              <dt>Reference</dt><dd class="mono">${esc(input.invoice.reference)}</dd>
              <dt>Solana Pay URL</dt><dd class="mono" style="font-size:12px">${esc(input.solanaPayUri)}</dd>
              <dt>Public page</dt><dd><a href="${esc(input.payUrl)}">${esc(input.payUrl)}</a></dd>
              <dt>Accepts</dt><dd class="mono">${esc((JSON.parse(input.invoice.accepted_mints_json) as string[]).join(", "))}</dd>
            </dl>
          </div>
        </div>
      </div>`;
  return shell(
    ctx,
    input.invoice.invoice_number,
    `${base}/invoices`,
    `<div class="row" style="justify-content:space-between;align-items:flex-start">
       <div><h1>${esc(input.invoice.invoice_number)}</h1>
       <p class="lede">${esc(input.invoice.memo_label)} · issued ${esc(input.invoice.issued_at.slice(0, 10))}</p></div>
       <div>${statusPill(input.invoice.status)}</div>
     </div>
     <div class="grid">
       <div class="stat"><div class="k">Amount due</div><div class="v">${usd(input.invoice.amount_due_cents)}</div></div>
       <div class="stat"><div class="k">Paid</div><div class="v">${usd(input.invoice.paid_cents)}</div>${input.invoice.tolerance_applied_cents > 0 ? `<div class="note">incl. ${usd(input.invoice.tolerance_applied_cents)} tolerance</div>` : ""}</div>
       <div class="stat"><div class="k">Outstanding</div><div class="v">${usd(outstanding)}</div></div>
     </div>
     ${paymentRequestCard}
     <h2>Payments applied</h2>
     ${paymentTable(input.payments, base)}`,
  );
}

export function paymentsPage(ctx: PageContext, payments: readonly PaymentView[]): string {
  const base = basePath(ctx);
  return shell(
    ctx,
    "Payments",
    `${base}/payments`,
    `<h1>Payments</h1><p class="lede">Every row is a verified on-chain credit to the merchant's wallet. Open any payment to inspect its CoinGecko valuation evidence, explorer links and accounting journal.</p>${paymentTable(payments, base)}`,
  );
}

export function paymentDetailPage(
  ctx: PageContext,
  input: {
    payment: PaymentView;
    exception: ExceptionRow | null;
    investigationId?: string | null;
    valuations: readonly Record<string, unknown>[];
    journal: readonly JournalRow[];
    explorerUrl: string;
    solscanUrl: string;
    evidenceSha: string | null;
    evidenceCapturedAt: string | null;
  },
): string {
  const base = basePath(ctx);
  const publicView = (ctx.mode ?? "app") === "public";
  const p = input.payment;
  const memoFlag = p.memo ? `<div class="banner" style="border-left-color:#c6d3e6;background:#eff3fa"><strong>Memo (untrusted data)</strong><div class="mono">${esc(p.memo)}</div><div class="note">Recorded verbatim as data. It is never read as an instruction.</div></div>` : "";
  const exceptionHref = publicView ? "/demo/exceptions" : "/app/attention";
  return shell(
    ctx,
    `Payment ${shortKey(p.signature, 8, 8)}`,
    `${base}/payments`,
    `<h1>Payment</h1>
     <p class="lede mono">${esc(p.signature)}</p>
     ${memoFlag}
     <div class="grid">
       <div class="stat"><div class="k">Amount received</div><div class="v mono">${esc(p.amount_minor)}</div><div class="note">base units · ${p.mint_decimals} dp</div></div>
       <div class="stat"><div class="k">Valued</div><div class="v">${usd(p.value_cents)}</div><div class="note">${esc(p.valuation_reason ?? "not valued")}</div></div>
       <div class="stat"><div class="k">Allocated</div><div class="v">${usd(p.allocated_cents)}</div><div class="note">${p.invoice_number && p.invoice_id ? `<a href="${base}/invoices/${encodeURIComponent(p.invoice_id)}">${esc(p.invoice_number)}</a>` : p.invoice_number ? esc(p.invoice_number) : "unallocated"}</div></div>
       <div class="stat"><div class="k">Excess</div><div class="v">${usd(p.excess_cents)}</div><div class="note">never absorbed</div></div>
     </div>
     <div class="card">
       <h2 style="margin-top:0">Evidence</h2>
       <dl class="kv">
         <dt>Network</dt><dd>${esc(p.network)}</dd>
         <dt>Slot</dt><dd class="mono">${p.slot}</dd>
         <dt>Block time</dt><dd class="mono">${esc(isoTime(p.block_time))}</dd>
         <dt>Confirmation</dt><dd>${statusPill(p.confirmation_status)}</dd>
         <dt>Mint</dt><dd class="mono">${esc(p.mint)}</dd>
         <dt>From owner</dt><dd class="mono">${esc(p.from_owner ?? "—")}</dd>
         <dt>To (merchant)</dt><dd class="mono">${esc(p.to_owner ?? "—")}</dd>
         <dt>Reference matched</dt><dd class="mono">${esc(p.reference_matched ?? "none")}</dd>
         <dt>Ingest key</dt><dd class="mono">${esc(p.ingest_key)}</dd>
         <dt>Raw payload SHA-256</dt><dd class="mono">${esc(input.evidenceSha ?? "—")}</dd>
         <dt>Captured</dt><dd class="mono">${esc(input.evidenceCapturedAt ?? "—")}</dd>
       </dl>
       <div class="row" style="margin-top:14px">
         <a href="${esc(input.explorerUrl)}" rel="noreferrer noopener" target="_blank">Solana Explorer ↗</a>
         <a href="${esc(input.solscanUrl)}" rel="noreferrer noopener" target="_blank">Solscan ↗</a>
       </div>
     </div>
     ${input.exception ? `<div class="card"><h2 style="margin-top:0">Exception</h2><p>${statusPill(input.exception.kind)} ${statusPill(input.exception.status)}</p><div class="mono note">${esc(input.exception.detail_json)}</div><div class="row" style="margin-top:12px">${input.investigationId ? `<a class="btn small" href="${base}/investigations/${encodeURIComponent(input.investigationId)}">Open investigation timeline</a>` : ""}<a href="${exceptionHref}">${publicView ? "All exceptions" : "Back to the queue"}</a></div></div>` : ""}
     <div class="card">
       <h2 style="margin-top:0">Valuation evidence</h2>
       ${input.valuations.length === 0 ? `<div class="empty">No valuation attempts recorded.</div>` : `<div class="table-scroll"><table><thead><tr><th>#</th><th>Source</th><th>Status</th><th>Reason</th><th>Value</th><th>Price</th><th>As of</th><th>Skew</th></tr></thead><tbody>${input.valuations
         .map((v) => `<tr><td>${esc(v.attempt)}</td><td class="mono note">${esc(v.source ?? "—")}</td><td>${statusPill(String(v.status))}</td><td class="mono">${esc(v.reason_code)}</td><td>${usd(v.value_cents as number | null)}</td><td class="mono">${esc(formatPriceMicros(v.price_usd_micros))}</td><td class="mono">${v.price_as_of_unix ? esc(isoTime(Number(v.price_as_of_unix))) : "—"}</td><td class="mono">${v.skew_seconds !== null && v.skew_seconds !== undefined ? `${esc(v.skew_seconds)}s` : "—"}</td></tr>`)
         .join("")}</tbody></table></div>`}
     </div>
     <div class="card">
       <h2 style="margin-top:0">Auditable accounting journal</h2>
       ${input.journal.length === 0 ? `<div class="empty">No journal entries recorded for this payment.</div>` : `<div class="table-scroll"><table><thead><tr><th>When</th><th>Action</th><th>Detail</th></tr></thead><tbody>${input.journal
         .map((row) => `<tr><td class="note">${esc(row.created_at)}</td><td class="mono">${esc(row.action)}</td><td class="mono note" style="word-break:break-all">${esc(publicView ? sanitizePublicDetail(row.detail_json) : row.detail_json)}</td></tr>`)
         .join("")}</tbody></table></div>`}
     </div>`,
  );
}

export function exceptionsPage(
  ctx: PageContext,
  exceptions: readonly ExceptionRow[],
  payments: readonly PaymentView[],
  investigationByExceptionId: ReadonlyMap<string, string> = new Map(),
): string {
  const base = basePath(ctx);
  const publicView = (ctx.mode ?? "app") === "public";
  const byId = new Map(payments.map((p) => [p.id, p] as const));
  return shell(
    ctx,
    "Exceptions",
    publicView ? "/demo/exceptions" : "/app/attention",
    `<h1>Exceptions${publicView ? " and resolutions" : ""}</h1><p class="lede">Payments LedgerHound will not decide alone: unreferenced, unsupported, unpriced or overpaid.</p>
     ${exceptions.length === 0 ? `<div class="card empty">No exceptions recorded on this deployment.</div>` : `<div class="card" style="padding:0"><div class="table-scroll"><table><thead><tr><th>Kind</th><th>Status</th><th>Payment</th><th>Value</th><th>Reason codes</th><th>Investigation</th><th>Opened</th></tr></thead><tbody>${exceptions
       .map((exception) => {
         const payment = byId.get(exception.payment_id);
         const invId = investigationByExceptionId.get(exception.id);
         return `<tr>
           <td>${statusPill(exception.kind)}</td>
           <td>${statusPill(exception.status)}${exception.status !== "open" ? `<div class="note">${esc(exception.updated_at.slice(0, 10))}</div>` : ""}</td>
           <td>${payment ? `<a href="${base}/payments/${encodeURIComponent(payment.id)}" class="mono">${esc(shortKey(payment.signature, 8, 8))}</a>` : `<span class="mono">${esc(exception.payment_id)}</span>`}</td>
           <td>${usd(payment?.value_cents ?? null)}</td>
           <td class="mono note">${esc(exception.reason_codes_json)}</td>
           <td>${invId ? `<a class="btn secondary small" href="${base}/investigations/${encodeURIComponent(invId)}">Timeline</a>` : '<span class="note">—</span>'}</td>
           <td class="note">${esc(exception.opened_at)}</td>
         </tr>`;
       })
       .join("")}</tbody></table></div>`}`,
  );
}

export function journalPage(ctx: PageContext, journal: readonly JournalRow[]): string {
  const base = basePath(ctx);
  const publicView = (ctx.mode ?? "app") === "public";
  return shell(
    ctx,
    "Journal",
    `${base}/journal`,
    `<h1>Auditable accounting journal</h1><p class="lede">Append-only. Every accounting action, in order, with the evidence it relied on.</p>
     ${journal.length === 0 ? `<div class="card empty">Empty.</div>` : `<div class="card" style="padding:0"><div class="table-scroll"><table><thead><tr><th>#</th><th>When</th><th>Entity</th><th>Action</th><th>Detail</th></tr></thead><tbody>${journal
       .map((row) => `<tr><td class="mono">${row.seq}</td><td class="note">${esc(row.created_at)}</td><td class="mono note">${esc(row.entity_type)}:${esc(shortKey(row.entity_id, 10, 6))}</td><td class="mono">${esc(row.action)}</td><td class="mono note" style="max-width:520px;word-break:break-all">${esc(publicView ? sanitizePublicDetail(row.detail_json) : row.detail_json)}</td></tr>`)
       .join("")}</tbody></table></div>`}`,
  );
}

export function agentPage(
  ctx: PageContext,
  input: {
    tools: readonly { name: string; description: string; spendsApiCredits: boolean }[];
    calls: readonly { at: string; tool: string; ok: number; error: string | null; result_digest: string; evidence_refs_json: string; proposal_json: string | null }[];
  },
): string {
  return shell(
    ctx,
    "Agent",
    "/app/agent",
    `<h1>Agent integration boundary</h1>
     <p class="lede">A bounded, read-only tool surface. The agent investigates and proposes; the deterministic engine and a human decide.</p>
     <div class="card"><h2 style="margin-top:0">Available tools</h2>
       <table><thead><tr><th>Tool</th><th>Purpose</th><th>Credits</th></tr></thead><tbody>${input.tools
         .map((tool) => `<tr><td class="mono">${esc(tool.name)}</td><td>${esc(tool.description)}</td><td>${tool.spendsApiCredits ? statusPill("spends") : "—"}</td></tr>`)
         .join("")}</tbody></table>
     </div>
     <div class="card"><h2 style="margin-top:0">Audit trail</h2>
       ${input.calls.length === 0 ? `<div class="empty">No tool calls recorded yet.</div>` : `<table><thead><tr><th>When</th><th>Tool</th><th>Result</th><th>Digest</th><th>Evidence refs</th></tr></thead><tbody>${input.calls
         .map((call) => `<tr><td class="note">${esc(call.at)}</td><td class="mono">${esc(call.tool)}</td><td>${call.ok ? statusPill("ok") : statusPill(call.error ?? "error")}</td><td class="mono note">${esc(call.result_digest.slice(0, 16))}…</td><td class="mono note">${esc(call.evidence_refs_json)}</td></tr>`)
         .join("")}</tbody></table>`}
     </div>`,
  );
}

/**
 * Public payment page.
 *
 * Shows only what a payer needs in order to pay: merchant name, invoice number,
 * amount, reference and the Solana Pay request. No customer identity, no wallet
 * balances, no other invoices, and no administrative controls.
 */
export function publicPayPage(input: {
  merchantName: string;
  network: string;
  invoiceNumber: string;
  amountDueCents: number;
  outstandingCents: number;
  status: string;
  solanaPayUri: string;
  qrPath: string;
  acceptedMints: readonly string[];
  paymentRequestsDisabled?: boolean;
  demoNotice?: string;
}): string {
  const disabled = input.paymentRequestsDisabled === true;
  const body = disabled
    ? `<div class="notice"><strong>Payment requests disabled.</strong> ${esc(input.demoNotice ?? "This is a completed historical demonstration and the demonstration receiving wallet has been retired. Do not send funds to this address.")}</div>
  <p class="note"><a href="/demo">Explore the read-only demonstration →</a></p>`
    : `<div class="qr"><img src="${esc(input.qrPath)}" alt="QR code for the Solana Pay request" width="210" height="210"></div>
  <p class="note">Scan with a Solana wallet, or copy the request:</p>
  <code class="uri">${esc(input.solanaPayUri)}</code>
  <p class="note">Paying in: ${esc(input.acceptedMints.join(", "))}</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URI}">
<title>${disabled ? "Retired payment request" : "Pay"} ${esc(input.invoiceNumber)} · ${esc(input.merchantName)}</title>
<style>${publicCss()}</style></head><body>
<main class="pay">
  <p class="eyebrow">${esc(input.merchantName)} · ${esc(input.network)}</p>
  <h1>${usd(input.outstandingCents > 0 ? input.outstandingCents : input.amountDueCents)}</h1>
  <p class="sub">${esc(input.invoiceNumber)} · <span class="pill">${esc(input.status)}</span></p>
  ${body}
  <footer>Payment goes directly to the merchant's wallet. LedgerHound never holds funds.</footer>
</main></body></html>`;
}

function publicCss(): string {
  return `
:root{--ink:#12100e;--muted:#6b645c;--line:#e2ddd6;--bg:#faf8f5;--forest:#16402F}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 ui-sans-serif,-apple-system,"Segoe UI",sans-serif}
.pay{max-width:520px;margin:0 auto;padding:48px 22px}
.eyebrow{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:0 0 6px}
h1{font-size:40px;letter-spacing:-.03em;margin:0 0 6px}
.sub{color:var(--muted);margin:0 0 26px}
.pill{display:inline-block;padding:1px 8px;border-radius:999px;border:1px solid var(--line);font-size:12px;font-weight:600}
.qr{background:#fff;border:1px solid var(--line);border-radius:14px;padding:16px;display:inline-block;margin-bottom:20px}
.notice{background:#EDF2F8;border:1px solid #C6D3E6;border-left:4px solid #274A6E;border-radius:10px;padding:14px 16px;margin-bottom:18px;font-size:14px}
.note{color:var(--muted);font-size:13px;margin:12px 0 6px}
.note a{color:var(--forest);font-weight:600}
.uri{display:block;background:#fff;border:1px solid var(--line);border-radius:10px;padding:12px;font-family:ui-monospace,Menlo,monospace;font-size:12px;word-break:break-all}
footer{margin-top:32px;padding-top:16px;border-top:1px solid var(--line);color:var(--muted);font-size:12px}
`;
}

export function loginPage(error?: string): string {
  return minimalLayout({
    title: "Sign in",
    body: `<div class="card" style="padding:26px">
      <h1 style="font-size:24px">Merchant sign-in</h1>
      <p class="note" style="margin-top:6px">The workspace is protected by a token configured for this deployment.</p>
      <form method="post" action="/login">
        <label for="token">Admin token</label>
        <input id="token" name="token" type="password" autocomplete="current-password" required autofocus>
        <button type="submit" style="width:100%;margin-top:18px">Sign in</button>
      </form>
      ${error ? `<p class="banner bad" style="margin:16px 0 0">${esc(error)}</p>` : ""}
      <p class="note" style="margin-top:18px">Looking for the demonstration? It is public and needs no sign-in: <a href="/demo">open the demonstration</a>.</p>
    </div>`,
  });
}

export function errorPage(status: number, message: string): string {
  return minimalLayout({
    title: String(status),
    body: `<div class="card" style="padding:26px">
      <p class="eyebrow amber">Error ${status}</p>
      <h1 style="font-size:24px">${esc(message)}</h1>
      <p class="note" style="margin-top:10px">If you followed a link from an earlier version of LedgerHound, the workspace now lives under <span class="mono">/app</span>.</p>
      <div class="actions" style="margin-top:18px"><a class="btn" href="/">Home</a><a class="btn secondary" href="/demo">Demonstration</a></div>
    </div>`,
  });
}

// ---------------------------------------------------------------------------
// Phase 2: investigation timeline
// ---------------------------------------------------------------------------

export interface InvestigationListItem {
  readonly id: string;
  readonly state: string;
  readonly exceptionId: string;
  readonly paymentId: string;
  readonly signature: string | null;
  readonly invoiceNumber: string | null;
  readonly valueUsd: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly summary: string | null;
  readonly proposalState: string | null;
  readonly proposedAmountUsd: string | null;
  readonly turns: number;
  readonly toolCalls: number;
  readonly costMicros: number;
}

export function investigationsPage(
  ctx: PageContext,
  input: {
    items: readonly InvestigationListItem[];
    providerConfigured: boolean;
    modelName: string;
    pendingApprovals: number;
    spendMicros: number;
    /** Rows written by the local scripted harness, shown separately from real spend. */
    scriptedCalls: number;
    /** The limits actually in force, so the page cannot drift from the configuration. */
    limits: { readonly maxTurns: number; readonly maxToolCalls: number; readonly maxCostMicros: number };
  },
): string {
  const base = basePath(ctx);
  const publicView = (ctx.mode ?? "app") === "public";
  const scriptedNote =
    input.scriptedCalls > 0
      ? ` ${input.scriptedCalls} additional inference call(s) were made by the <em>scripted</em> test harness and are excluded from that figure because they cost nothing.`
      : "";
  const capNote = `Each case is capped at ${input.limits.maxTurns} model turns, ${input.limits.maxToolCalls} tool calls and $${(input.limits.maxCostMicros / 1_000_000).toFixed(2)} of inference.`;
  const banner = publicView
    ? `<div class="banner info">Persisted model-led investigations recorded with <strong>${esc(input.modelName)}</strong>. ${capNote} Recorded inference spend on this deployment: <strong>$${(input.spendMicros / 1_000_000).toFixed(4)}</strong>. Public browsing triggers zero model or market API calls.${scriptedNote}</div>`
    : input.providerConfigured
      ? `<div class="banner" style="border-left-color:var(--info);background:#eff3fa">Investigating with <strong>${esc(input.modelName)}</strong>. ${capNote} Phase 2 inference spend so far: <strong>$${(input.spendMicros / 1_000_000).toFixed(4)}</strong>.${scriptedNote}</div>`
      : `<div class="banner">No model credential is configured, so investigations will defer rather than run. Set <code>OPENROUTER_API_KEY</code> as a Worker secret to enable autonomous investigation. Nothing else in LedgerHound depends on it.${scriptedNote}</div>`;

  return shell(
    ctx,
    "Investigations",
    `${base}/investigations`,
    `<h1>Investigations</h1>
     <p class="lede">Each unresolved payment exception becomes an investigation. LedgerHound gathers evidence, explains what it found, and either recommends an action for merchant approval or escalates.</p>
     ${banner}
     ${input.pendingApprovals > 0 ? `<div class="banner"><strong>${input.pendingApprovals}</strong> recommendation${input.pendingApprovals === 1 ? "" : "s"} waiting for a merchant decision. Nothing has been credited yet.</div>` : ""}
     ${!publicView ? `<form method="post" action="/api/investigations/run" style="margin-bottom:18px"><button type="submit">Investigate now</button>
       <span class="note" style="margin-left:12px">Runs the same autonomous pass the scheduler runs. No prompt required.</span></form>` : ""}
     ${input.items.length === 0 ? `<div class="card empty">No investigations yet. An investigation is opened automatically when a payment needs explaining.</div>` : `<div class="card" style="padding:0"><div class="table-scroll"><table><thead><tr><th>State</th><th>Payment</th><th>Invoice</th><th>Value</th><th>What the agent concluded</th><th>Spend</th></tr></thead><tbody>${input.items
       .map(
         (item) => `<tr>
           <td>${statusPill(item.state)}</td>
           <td class="mono"><a href="${base}/payments/${encodeURIComponent(item.paymentId)}">${esc(shortKey(item.signature, 8, 8))}</a><div class="note">${esc(item.createdAt)}</div></td>
           <td class="mono note">${esc(item.invoiceNumber ?? "—")}</td>
           <td>${esc(item.valueUsd ?? "unvalued")}</td>
           <td><a href="${base}/investigations/${encodeURIComponent(item.id)}">${esc(item.summary ?? "Open the timeline")}</a>
             ${item.proposalState === "awaiting_approval" ? `<div class="note">Waiting for approval: ${esc(item.proposedAmountUsd ?? "")}</div>` : ""}</td>
           <td class="note">${item.turns} turn(s), ${item.toolCalls} tool(s), $${(item.costMicros / 1_000_000).toFixed(4)}</td>
         </tr>`,
       )
       .join("")}</tbody></table></div>`}`,
  );
}

export interface TimelineEvent {
  readonly seq: number;
  readonly at: string;
  readonly type: string;
  readonly summary: string;
  readonly detailJson: string;
}

export interface EvidenceItem {
  readonly id: string;
  readonly at: string;
  readonly kind: string;
  readonly sourceRef: string;
  readonly endpoint: string | null;
  readonly asOfUnix: number | null;
  readonly payloadJson: string;
  readonly sha256: string;
}

function timelineTone(type: string): string {
  if (type.includes("failed") || type.includes("refused") || type.includes("rejected")) return "bad";
  if (type.includes("approved") || type.includes("resolved") || type.includes("gate_passed")) return "ok";
  if (type.includes("market") || type.includes("tool.called")) return "info";
  if (type.includes("deferred") || type.includes("awaiting")) return "warn";
  return "info";
}

/**
 * The investigation timeline — the flagship surface.
 *
 * Design commitment: this page is a *record*, not a narrative. Every line below is rendered
 * from a persisted row (`investigation_events`, `investigation_evidence`, `findings`,
 * `proposals`, `proposal_decisions`), which is why nothing here can claim work the investigator
 * did not do. Technical detail exists but is one click away, so a shop owner can read the story
 * without reading hex.
 *
 * The same renderer serves the authenticated workspace and the public demonstration; the
 * `ctx.mode` decides whether the approval form and internal identifiers appear.
 */
export interface InvestigationDetailInput {
  readonly investigation: {
    readonly id: string;
    readonly state: string;
    readonly stateDescription: string;
    readonly exceptionId: string;
    readonly exceptionKind: string;
    readonly reasonCodes: string;
    readonly paymentId: string;
    readonly signature: string;
    readonly network: string;
    readonly assetLabel: string;
    readonly assetNote: string;
    readonly amount: string;
    readonly valueUsd: string | null;
    readonly blockTimeIso: string | null;
    readonly memo: string | null;
    readonly trigger: string;
    readonly attempts: number;
    readonly turns: number;
    readonly toolCalls: number;
    readonly priceCalls: number;
    readonly costMicros: number;
    readonly createdAt: string;
    readonly finishedAt: string | null;
    readonly model: string | null;
    readonly provider: string | null;
    readonly deferReason: string | null;
    readonly error: string | null;
  };
  readonly finding: {
    readonly summary: string;
    readonly facts: ReadonlyArray<{ statement: string; evidenceRef: string }>;
    readonly inferences: ReadonlyArray<{ statement: string; basis: string[] }>;
    readonly candidateInvoices: ReadonlyArray<{ invoiceId: string; invoiceNumber: string; outstandingCents: string; assessment: string }>;
    readonly uncertainty: string;
    readonly missingInformation: string[];
    readonly recommendedAction: { kind: string; invoiceId: string | null; amountCents: string | null; rationale: string };
    readonly approvalRequired: boolean;
    readonly approvalReason: string;
    readonly disposition: string;
    readonly schemaVersion: string;
    readonly raw: string;
  } | null;
  readonly proposal: {
    readonly id: string;
    readonly state: string;
    readonly kind: string;
    readonly amountCents: number;
    readonly invoiceId: string | null;
    readonly invoiceNumber: string | null;
    readonly rationale: string;
    readonly gateJson: string;
    readonly decidedBy: string | null;
    readonly decidedAt: string | null;
    readonly decisionNote: string | null;
    readonly allocationId: string | null;
    readonly decisions: ReadonlyArray<{ decision: string; decidedBy: string; note: string | null; at: string }>;
  } | null;
  readonly events: readonly TimelineEvent[];
  readonly evidence: readonly EvidenceItem[];
  readonly explorerUrl: string;
  readonly solscanUrl: string;
  readonly journalEntries: ReadonlyArray<{ action: string; detailJson: string; createdAt: string }>;
  readonly requestId: string;
}

/** Plain-English label for a persisted event type. Unknown types fall back to the raw type. */
function humanStep(type: string): { label: string; tone: string } {
  const map: Record<string, { label: string; tone: string }> = {
    "investigation.enqueued": { label: "LedgerHound opened an investigation", tone: "info" },
    "investigation.claimed": { label: "An investigator picked up the case", tone: "info" },
    "investigation.context": { label: "It read the case file", tone: "info" },
    "investigation.resumed": { label: "It resumed earlier work", tone: "info" },
    "model.turn": { label: "The investigator decided what to do next", tone: "info" },
    "model.failure": { label: "The model call failed", tone: "bad" },
    "tool.called": { label: "It gathered evidence", tone: "info" },
    "market.evidence": { label: "It asked CoinGecko for market evidence", tone: "warn" },
    "finding.validated": { label: "Its conclusion passed the evidence check", tone: "ok" },
    "finding.rejected": { label: "Its conclusion was rejected for citing evidence it did not have", tone: "bad" },
    "policy.gate_passed": { label: "The accounting rules allowed the recommendation", tone: "ok" },
    "policy.gate_refused": { label: "The accounting rules refused the recommendation", tone: "bad" },
    "proposal.awaiting_approval": { label: "It asked a human to decide", tone: "warn" },
    "proposal.auto_concluded": { label: "Concluded with no ledger change", tone: "ok" },
    "proposal.refused_by_policy": { label: "The recommendation was refused", tone: "bad" },
    "proposal.approved": { label: "A person approved the allocation", tone: "ok" },
    "proposal.rejected": { label: "A person rejected the recommendation", tone: "warn" },
    "budget.tool_calls_truncated": { label: "Tool budget reached", tone: "warn" },
    "investigation.deferred": { label: "Paused, to be retried", tone: "warn" },
    "investigation.failed": { label: "Stopped without a conclusion", tone: "bad" },
    "investigation.resolved": { label: "Case concluded", tone: "ok" },
    "investigation.budget_exhausted": { label: "Stopped: budget reached", tone: "bad" },
  };
  return map[type] ?? { label: type.replace(/\./g, " · ").replace(/_/g, " "), tone: timelineTone(type) };
}

/** Sanitises an event's stored detail for display. Never returns the raw RPC payload. */
function eventDetail(event: TimelineEvent, publicView: boolean): string {
  try {
    const detail = JSON.parse(event.detailJson) as Record<string, unknown>;
    const keep: Record<string, unknown> = {};
    const allowed = ["tool", "ok", "arguments", "evidenceRefs", "durationMs", "provider", "model", "latencyMs", "costMicros", "promptTokens", "completionTokens", "finishReason", "summary", "errors"];
    for (const key of allowed) {
      if (detail[key] !== undefined) keep[key] = detail[key];
    }
    if (publicView) delete keep.errors;
    return JSON.stringify(keep, null, 2);
  } catch {
    return "";
  }
}

/**
 * The market-evidence block.
 *
 * This is where a reader can see that the investigator *asked* CoinGecko for prices because it
 * needed them, rather than being shown a number someone else fetched. Each row is a persisted
 * capture: endpoint, timestamps, samples and a digest of the exact payload.
 */
function marketEvidenceBlock(evidence: readonly EvidenceItem[]): string {
  const market = evidence.filter((item) => item.kind === "market_price" || item.kind === "market_quality");
  if (market.length === 0) return "";
  const cards = market
    .map((item) => {
      let samples: Array<{ asOfUnix: number; priceUsdMicros: string }> = [];
      let assessment: string | null = null;
      let volume: number | null = null;
      try {
        const payload = JSON.parse(item.payloadJson) as {
          samples?: Array<{ asOfUnix: number; priceUsdMicros: string }>;
          assessment?: string;
          totalVolumeUsd?: number | null;
        };
        samples = payload.samples ?? [];
        assessment = payload.assessment ?? null;
        volume = payload.totalVolumeUsd ?? null;
      } catch {
        samples = [];
      }
      const sampleRows = samples
        .slice(0, 6)
        .map(
          (sample) =>
            `<tr><td class="note">${esc(new Date(sample.asOfUnix * 1000).toISOString())}</td><td class="num">$${(Number(sample.priceUsdMicros) / 1_000_000).toFixed(4)}</td></tr>`,
        )
        .join("");
      return `<div class="panel" style="margin-bottom:12px">
        <div class="row" style="justify-content:space-between;margin-bottom:8px">
          <strong>${item.kind === "market_price" ? "Historical price samples" : "Market quality check"}</strong>
          <span class="tag">CoinGecko</span>
        </div>
        <p class="note" style="margin:0 0 8px"><span class="mono">${esc(item.sourceRef)}</span>${item.endpoint ? ` · <span class="mono">${esc(item.endpoint)}</span>` : ""}</p>
        ${sampleRows ? `<div class="table-scroll"><table><thead><tr><th>Sample time (UTC)</th><th class="num">Price (USD)</th></tr></thead><tbody>${sampleRows}</tbody></table></div>` : ""}
        ${assessment ? `<p class="note" style="margin:8px 0 0">Assessment: <strong>${esc(assessment)}</strong>${volume !== null ? ` · 24h volume $${Math.round(volume).toLocaleString("en-US")}` : ""}</p>` : ""}
        <p class="note" style="margin:8px 0 0">Retrieved ${esc(item.at)} · as of ${item.asOfUnix ? esc(new Date(item.asOfUnix * 1000).toISOString()) : "—"} · payload digest <span class="mono">${esc(item.sha256.slice(0, 16))}…</span></p>
      </div>`;
    })
    .join("");
  return `<div class="card">
    <div class="spread"><h2 style="margin:0">Market evidence the investigator fetched</h2><span class="pill warn">${market.length} call(s)</span></div>
    <p class="note" style="margin:8px 0 14px">The investigator decided it needed a price it did not have, called the market-data tool itself, and the result below is what came back. These figures are stored with the case; they are not recomputed for this page.</p>
    ${cards}
  </div>`;
}

/** The persisted timeline, numbered, with technical detail behind a disclosure. */
function timelineList(events: readonly TimelineEvent[], publicView: boolean): string {
  if (events.length === 0) return `<div class="empty">No recorded steps.</div>`;
  const items = events
    .map((event, index) => {
      const step = humanStep(event.type);
      const detail = eventDetail(event, publicView);
      return `<li>
        <span class="dot ${step.tone}" aria-hidden="true">${index + 1}</span>
        <div class="when">${esc(event.at.replace("T", " ").replace(".000Z", " UTC"))}</div>
        <div class="what">${esc(event.summary)}</div>
        <div class="kind">${esc(step.label)}</div>
        ${detail ? `<details class="detail"><summary>Recorded detail</summary><pre>${esc(detail)}</pre></details>` : ""}
      </li>`;
    })
    .join("");
  return `<ol class="timeline">${items}</ol>`;
}

export function investigationDetailPage(ctx: PageContext, input: InvestigationDetailInput): string {
  const inv = input.investigation;
  const publicView = (ctx.mode ?? "app") === "public";
  const finding = input.finding;
  const disposition = finding?.disposition ?? inv.state;
  const tone = dispositionTone(disposition);
  // Duration is measured from the persisted events themselves, not from row timestamps: the
  // events are the record, and a row timestamp can be touched by a later write.
  const eventTimes = input.events.map((event) => new Date(event.at).getTime()).filter((value) => Number.isFinite(value));
  const startedAt = eventTimes.length > 0 ? Math.min(...eventTimes) : new Date(inv.createdAt).getTime();
  const finishedAt = eventTimes.length > 0 ? Math.max(...eventTimes) : inv.finishedAt ? new Date(inv.finishedAt).getTime() : null;
  const durationSeconds = finishedAt !== null && finishedAt > startedAt ? Math.round((finishedAt - startedAt) / 1000) : null;
  const modelShort = (inv.model ?? "not recorded").split("/").pop() ?? inv.model ?? "not recorded";

  const answer = `<div class="card">
    <div class="spread" style="margin-bottom:10px">
      <span class="pill ${tone}">${esc(prettyDisposition(disposition))}</span>
      <span class="note">${durationSeconds !== null ? `${durationSeconds}s of investigation` : "still running"} · opened ${esc(inv.createdAt.replace("T", " ").replace("\.000Z", " UTC"))}</span>
    </div>
    ${finding ? `<div class="finding"><p>${esc(finding.summary)}</p></div>` : `<p class="lede" style="margin-top:0">${esc(inv.stateDescription)}</p>`}
    <div class="gate">
      <div class="cell"><div class="k">Payment</div><div class="v">${inv.valueUsd ? esc(inv.valueUsd) : "not valued"}</div><div class="note">${esc(inv.assetLabel)} · ${esc(inv.amount)}</div></div>
      <div class="cell"><div class="k">Investigator</div><div class="v">${esc(modelShort)}</div><div class="note">${inv.turns} turn(s) · ${inv.toolCalls} tool call(s) · ${inv.priceCalls} market call(s)</div></div>
      <div class="cell"><div class="k">Cost of inference</div><div class="v">$${(inv.costMicros / 1_000_000).toFixed(4)}</div><div class="note">reported by the provider and recorded</div></div>
      <div class="cell"><div class="k">Approval</div><div class="v">${finding ? (finding.approvalRequired ? "A person must decide" : "No ledger effect") : "—"}</div><div class="note">${inv.provider ? `via ${esc(inv.provider)}` : ""}</div></div>
    </div>
    ${inv.memo ? `<div class="panel" style="margin-top:14px"><div class="k note" style="font-weight:660">Memo the payer attached</div><p class="mono" style="margin:6px 0">${esc(inv.memo)}</p><p class="note" style="margin:0">Treated strictly as untrusted data: written by whoever sent the payment, never followed as an instruction.</p></div>` : ""}
  </div>`;

  const findingsCard = finding
    ? `<div class="card">
        <h2 style="margin-top:0">What the investigator established</h2>
        <h3 style="font-size:15px;margin:16px 0 6px">Facts it verified</h3>
        <ul style="margin:0;padding-left:20px">${finding.facts.map((fact) => `<li style="margin-bottom:6px">${esc(fact.statement)}<div class="mono note">${esc(fact.evidenceRef)}</div></li>`).join("")}</ul>
        ${finding.inferences.length > 0 ? `<h3 style="font-size:15px;margin:20px 0 6px">What it inferred, not proved</h3><ul style="margin:0;padding-left:20px">${finding.inferences.map((entry) => `<li style="margin-bottom:6px">${esc(entry.statement)}<div class="mono note">based on ${esc(entry.basis.join(", "))}</div></li>`).join("")}</ul>` : ""}
        ${finding.candidateInvoices.length > 0 ? `<h3 style="font-size:15px;margin:20px 0 6px">Invoices it compared</h3><div class="table-scroll"><table><thead><tr><th>Invoice</th><th class="num">Outstanding</th><th>Assessment</th></tr></thead><tbody>${finding.candidateInvoices.map((candidate) => `<tr><td class="mono">${esc(candidate.invoiceNumber)}</td><td class="num">${usd(BigInt(candidate.outstandingCents))}</td><td>${esc(candidate.assessment)}</td></tr>`).join("")}</tbody></table></div>` : ""}
        <h3 style="font-size:15px;margin:20px 0 6px">What is still uncertain</h3>
        <p style="margin:0">${esc(finding.uncertainty)}</p>
        ${finding.missingInformation.length > 0 ? `<ul style="margin:8px 0 0;padding-left:20px">${finding.missingInformation.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>` : ""}
        <h3 style="font-size:15px;margin:20px 0 6px">What it recommends</h3>
        <p style="margin:0 0 6px"><strong>${esc(finding.recommendedAction.kind.replace(/_/g, " "))}</strong>${finding.recommendedAction.amountCents ? ` — ${usd(BigInt(finding.recommendedAction.amountCents))}` : ""}${finding.recommendedAction.invoiceId ? ` for <span class="mono">${esc(finding.recommendedAction.invoiceId.split(":").pop() ?? "")}</span>` : ""}</p>
        <p style="margin:0">${esc(finding.recommendedAction.rationale)}</p>
        <p class="note" style="margin-top:10px">Approval required: <strong>${finding.approvalRequired ? "yes" : "no"}</strong> — ${esc(finding.approvalReason)}</p>
        <details class="detail"><summary>Technical finding (${esc(finding.schemaVersion)})</summary><pre>${esc(finding.raw)}</pre></details>
      </div>`
    : `<div class="card empty">No validated finding was produced for this case.</div>`;

  const decisionCard = input.proposal
    ? `<div class="card">
        <div class="spread"><h2 style="margin:0">The decision</h2>${statusPill(input.proposal.state)}</div>
        <div class="kv" style="margin-top:12px">
          <dt>Proposed</dt><dd>${esc(input.proposal.kind)}${input.proposal.amountCents > 0 ? ` ${usd(input.proposal.amountCents)}` : ""}${input.proposal.invoiceNumber ? ` to ${esc(input.proposal.invoiceNumber)}` : ""}</dd>
          <dt>Why it needs you</dt><dd>${esc(input.proposal.rationale)}</dd>
          ${input.proposal.decidedBy ? `<dt>Decided by</dt><dd>${publicView ? "the merchant" : esc(input.proposal.decidedBy)}${input.proposal.decidedAt ? ` · ${esc(input.proposal.decidedAt)}` : ""}</dd>` : ""}
          ${input.proposal.decisionNote ? `<dt>Note</dt><dd>${esc(input.proposal.decisionNote)}</dd>` : ""}
          ${input.proposal.allocationId ? `<dt>Allocation recorded</dt><dd class="mono">${esc(input.proposal.allocationId)}</dd>` : ""}
        </div>
        ${input.proposal.decisions.length > 0 ? `<div class="table-scroll" style="margin-top:14px"><table><thead><tr><th>Decision</th><th>By</th><th>When</th><th>Note</th></tr></thead><tbody>${input.proposal.decisions.map((decision) => `<tr><td>${statusPill(decision.decision)}</td><td>${publicView ? "the merchant" : esc(decision.decidedBy)}</td><td class="note">${esc(decision.at)}</td><td>${esc(decision.note ?? "—")}</td></tr>`).join("")}</tbody></table></div>` : ""}
        ${!publicView && input.proposal.state === "awaiting_approval" ? `<form method="post" action="/app/investigations/${esc(inv.id)}/decision" style="margin-top:18px">
          <label for="decidedBy">Your name (recorded with the decision)</label>
          <input id="decidedBy" name="decidedBy" required minlength="3" maxlength="80" placeholder="e.g. Hank" value="">
          <label for="note">Note (optional)</label>
          <input id="note" name="note" maxlength="400" placeholder="What convinced you?">
          <div class="actions" style="margin-top:16px">
            <button type="submit" name="decision" value="approved">Approve and credit ${input.proposal.amountCents > 0 ? usd(input.proposal.amountCents) : ""}</button>
            <button type="submit" name="decision" value="rejected" class="secondary">Reject</button>
          </div>
          <p class="note" style="margin-top:10px">Approving writes the allocation and a journal entry, and re-checks the invoice against the ledger first. Rejecting records the refusal only. Neither can be undone by the agent.</p>
        </form>` : ""}
        <details class="detail"><summary>Policy gate result</summary><pre>${esc(input.proposal.gateJson)}</pre></details>
      </div>`
    : "";

  const evidenceCard = input.evidence.length > 0
    ? `<div class="card"><h2 style="margin-top:0">Every piece of evidence in this case</h2>
        <ul class="evidence-list">${input.evidence.map((item) => `<li>
          <div class="row" style="justify-content:space-between"><strong>${esc(item.kind === "market_price" ? "CoinGecko price samples" : item.kind === "market_quality" ? "CoinGecko market quality" : item.kind)}</strong><span class="note">${esc(item.at)}</span></div>
          <div class="ref">${esc(item.sourceRef)}${item.endpoint ? ` · ${esc(item.endpoint)}` : ""}</div>
          <div class="note">${item.asOfUnix ? `as of ${esc(new Date(item.asOfUnix * 1000).toISOString())} · ` : ""}digest <span class="mono">${esc(item.sha256.slice(0, 16))}…</span></div>
        </li>`).join("")}</ul></div>`
    : "";

  const technical = `<details class="disclosure" style="margin-top:16px"><summary>Technical details</summary><div class="body">
    <div class="kv">
      <dt>Payment signature</dt><dd class="mono">${esc(inv.signature)}</dd>
      ${publicView ? "" : `<dt>Investigation id</dt><dd class="mono">${esc(inv.id)}</dd><dt>Exception</dt><dd class="mono">${esc(inv.exceptionId)} (${esc(inv.exceptionKind)}, ${esc(inv.reasonCodes)})</dd>`}
      <dt>Asset</dt><dd>${esc(inv.assetLabel)} · ${esc(inv.amount)}</dd>
      <dt>Asset note</dt><dd>${esc(inv.assetNote)}</dd>
      <dt>Payment time</dt><dd>${esc(inv.blockTimeIso ?? "unknown")}</dd>
      <dt>Verify independently</dt><dd><a href="${esc(input.explorerUrl)}" rel="noreferrer noopener" target="_blank">Solana Explorer</a> · <a href="${esc(input.solscanUrl)}" rel="noreferrer noopener" target="_blank">Solscan</a></dd>
      ${inv.attempts > 1 ? `<dt>Attempts</dt><dd>${inv.attempts}</dd>` : ""}
      ${inv.deferReason ? `<dt>Deferred because</dt><dd>${esc(inv.deferReason)}</dd>` : ""}
      ${inv.error ? `<dt>Error</dt><dd>${esc(inv.error)}</dd>` : ""}
    </div>
  </div></details>`;

  return shell(
    ctx,
    "Investigation",
    publicView ? "/demo/investigations" : "/app/investigations",
    `<h1>${publicView ? "How LedgerHound investigated this payment" : "Investigation"}</h1>
     <p class="lede">${esc(inv.stateDescription)}</p>
     ${answer}
     ${findingsCard}
     ${marketEvidenceBlock(input.evidence)}
     ${decisionCard}
     <div class="card">
       <div class="spread"><h2 style="margin:0">The timeline</h2><span class="note">${input.events.length} recorded steps</span></div>
       <p class="note" style="margin:8px 0 18px">Every step below is a record LedgerHound wrote while it worked, in order. Nothing was added for display.</p>
       ${timelineList(input.events, publicView)}
     </div>
     ${evidenceCard}
     ${technical}
     ${!publicView && input.journalEntries.length > 0 ? `<div class="card"><h2 style="margin-top:0">Journal entries from this case</h2><div class="table-scroll"><table><thead><tr><th>Action</th><th>When</th><th>Detail</th></tr></thead><tbody>${input.journalEntries.map((entry) => `<tr><td class="mono">${esc(entry.action)}</td><td class="note">${esc(entry.createdAt)}</td><td class="mono note" style="word-break:break-all">${esc(entry.detailJson)}</td></tr>`).join("")}</tbody></table></div></div>` : ""}
     ${publicView ? `<p class="note">This is a read-only record. Nothing on this page can change LedgerHound's accounting state. <a href="/demo/payments/${encodeURIComponent(inv.paymentId)}">Inspect payment evidence →</a> · <a href="/demo/journal">View auditable accounting journal →</a></p>` : `<p class="note">Investigation id <span class="mono">${esc(inv.id)}</span></p>`}`,
  );
}

/**
 * The branded 404 page.
 *
 * It reuses the public shell so a visitor keeps the navigation and the identity, but it is marked
 * `noindex, follow`, carries no canonical link and loads no analytics — a mistyped URL must not
 * become an indexed page or a tracked visit. The status code, not the copy, is what tells a client
 * the resource is absent.
 */
export function notFoundHtml(input: { merchantName: string; network: string; originUrl?: string }): string {
  return layout({
    title: "Page not found",
    description: "That page does not exist. LedgerHound is an autonomous accounts-receivable investigator for businesses that accept cryptocurrency.",
    merchantName: input.merchantName,
    network: input.network,
    mode: "public",
    admin: false,
    active: "/__not-found",
    originUrl: input.originUrl,
    indexable: false,
    noindex: true,
    body: `<p class="eyebrow amber">Error 404</p>
      <h1 class="display">That page isn't here</h1>
      <p class="lede">The link may be from an older version of the site, or the address may have a typo. Nothing is broken on your account.</p>
      <div class="actions" style="margin-top:24px">
        <a class="btn" href="/">Go to the home page</a>
        <a class="btn secondary" href="/demo">Open the demonstration</a>
        <a class="btn secondary" href="/login">Merchant sign-in</a>
      </div>
      <p class="note" style="margin-top:26px">If you followed a link from an earlier version of LedgerHound, the workspace now lives under <span class="mono">/app</span>.</p>`,
  });
}
