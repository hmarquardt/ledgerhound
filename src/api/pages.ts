/** Server-rendered pages for the Phase 1 workflow. */

import type { ExceptionRow, InvoiceRow, JournalRow, PaymentView } from "../db/rows.ts";
import { esc, isoTime, shortKey, statusPill, usd } from "./html.ts";
import { layout } from "./layout.ts";

export interface PageContext {
  readonly merchantName: string;
  readonly network: string;
  readonly admin: boolean;
  readonly walletAddress: string;
}

function shell(ctx: PageContext, title: string, active: string, body: string): string {
  return layout({ title, merchantName: ctx.merchantName, network: ctx.network, active, admin: ctx.admin, body });
}

export function overviewPage(
  ctx: PageContext,
  input: {
    stats: { invoices: number; open: number; paid: number; payments: number; exceptions: number; valuedCents: number; allocatedCents: number; excessCents: number; conservationOk: boolean };
    invoices: InvoiceRow[];
    payments: PaymentView[];
    exceptions: ExceptionRow[];
    lastRun: { id: string; state: string; started_at: string; stats_json: string | null } | null;
    usingTestToken: boolean;
  },
): string {
  const runSummary = input.lastRun
    ? `<div class="card"><h2 style="margin-top:0">Last ingestion run</h2>
        <div class="kv"><dt>Run</dt><dd class="mono">${esc(input.lastRun.id)}</dd>
        <dt>State</dt><dd>${statusPill(input.lastRun.state)}</dd>
        <dt>Started</dt><dd>${esc(input.lastRun.started_at)}</dd>
        <dt>Stages</dt><dd class="mono" style="white-space:pre-wrap">${esc(prettyStats(input.lastRun.stats_json))}</dd></div></div>`
    : `<div class="card empty">No ingestion run yet. Use “Run ingestion” to discover payments.</div>`;

  return shell(
    ctx,
    "Overview",
    "/",
    `<h1>Receivables at a glance</h1>
     <p class="lede">Payments arrive in your own wallet. LedgerHound discovers, verifies, values and reconciles them — and shows its evidence.</p>
     ${input.usingTestToken ? `<div class="banner"><strong>Demonstration assets.</strong> This deployment accepts a self-issued Devnet test token. It is not USDC and has no monetary value.</div>` : ""}
     <div class="grid">
       <div class="stat"><div class="k">Invoices</div><div class="v">${input.stats.invoices}</div><div class="note">${input.stats.open} open · ${input.stats.paid} paid</div></div>
       <div class="stat"><div class="k">Payments seen</div><div class="v">${input.stats.payments}</div><div class="note">verified on chain</div></div>
       <div class="stat"><div class="k">Exceptions</div><div class="v">${input.stats.exceptions}</div><div class="note">awaiting a decision</div></div>
       <div class="stat"><div class="k">Allocated</div><div class="v">${usd(input.stats.allocatedCents)}</div><div class="note">of ${usd(input.stats.valuedCents)} valued</div></div>
     </div>
     <div class="card">
       <div class="row" style="justify-content:space-between">
         <div><strong>Conservation check</strong><div class="note">valued = allocated + unallocated/excess</div></div>
         <div>${statusPill(input.stats.conservationOk ? "balanced" : "imbalance")}
           <span class="mono">${usd(input.stats.allocatedCents)} + ${usd(input.stats.excessCents)} = ${usd(input.stats.valuedCents)}</span></div>
       </div>
     </div>
     ${ctx.admin ? `<form method="post" action="/api/ingest" style="margin-bottom:18px"><button type="submit">Run ingestion</button></form>` : ""}
     <h2>Recent invoices</h2>
     ${invoiceTable(input.invoices.slice(0, 5))}
     <h2>Recent payments</h2>
     ${paymentTable(input.payments.slice(0, 5))}
     ${runSummary}`,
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

export function invoiceTable(invoices: readonly InvoiceRow[]): string {
  if (invoices.length === 0) return `<div class="card empty">No invoices yet.</div>`;
  return `<div class="card" style="padding:0"><table>
    <thead><tr><th>Invoice</th><th>Status</th><th>Due</th><th>Paid</th><th>Outstanding</th><th>Issued</th></tr></thead>
    <tbody>${invoices
      .map((invoice) => {
        const outstanding = Math.max(invoice.amount_due_cents - invoice.paid_cents, 0);
        return `<tr>
          <td><a href="/invoices/${esc(invoice.id)}">${esc(invoice.invoice_number)}</a><div class="note">${esc(invoice.memo_label)}</div></td>
          <td>${statusPill(invoice.status)}</td>
          <td>${usd(invoice.amount_due_cents)}</td>
          <td>${usd(invoice.paid_cents)}${invoice.tolerance_applied_cents > 0 ? `<div class="note">${usd(invoice.tolerance_applied_cents)} tolerance</div>` : ""}</td>
          <td>${usd(outstanding)}</td>
          <td class="note">${esc(invoice.issued_at.slice(0, 10))}</td>
        </tr>`;
      })
      .join("")}</tbody></table></div>`;
}

export function paymentTable(payments: readonly PaymentView[]): string {
  if (payments.length === 0) return `<div class="card empty">No payments discovered yet.</div>`;
  return `<div class="card" style="padding:0"><table>
    <thead><tr><th>Signature</th><th>Asset</th><th>Amount</th><th>Value</th><th>State</th><th>Invoice</th></tr></thead>
    <tbody>${payments
      .map(
        (payment) => `<tr>
        <td><a href="/payments/${esc(payment.id)}" class="mono">${esc(shortKey(payment.signature, 8, 8))}</a><div class="note">slot ${payment.slot} · ${esc(isoTime(payment.block_time))}</div></td>
        <td class="mono">${esc(shortKey(payment.mint, 8, 6))}</td>
        <td class="mono">${esc(payment.amount_minor)}<div class="note">${payment.mint_decimals} dp</div></td>
        <td>${usd(payment.value_cents)}</td>
        <td>${statusPill(payment.state)}</td>
        <td>${payment.invoice_number ? esc(payment.invoice_number) : '<span class="note">unallocated</span>'}</td>
      </tr>`,
      )
      .join("")}</tbody></table></div>`;
}

export function invoicesPage(ctx: PageContext, invoices: readonly InvoiceRow[]): string {
  return shell(
    ctx,
    "Invoices",
    "/invoices",
    `<div class="row" style="justify-content:space-between;align-items:flex-end">
       <div><h1>Invoices</h1><p class="lede">USD amounts, paid in crypto to your own wallet.</p></div>
       ${ctx.admin ? `<a href="/invoices/new"><button type="button">New invoice</button></a>` : ""}
     </div>
     ${invoiceTable(invoices)}`,
  );
}

export function newInvoicePage(ctx: PageContext, input: { acceptedMints: readonly string[]; defaultToleranceCents: number; nextNumber: string; error?: string }): string {
  return shell(
    ctx,
    "New invoice",
    "/invoices",
    `<h1>New invoice</h1>
     <p class="lede">LedgerHound creates a unique Solana Pay reference so the payment can be matched automatically.</p>
     ${input.error ? `<div class="banner">${esc(input.error)}</div>` : ""}
     <form method="post" action="/invoices" class="card">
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
  },
): string {
  const outstanding = Math.max(input.invoice.amount_due_cents - input.invoice.paid_cents, 0);
  return shell(
    ctx,
    input.invoice.invoice_number,
    "/invoices",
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
     <div class="card">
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
     </div>
     <h2>Payments applied</h2>
     ${paymentTable(input.payments)}`,
  );
}

export function paymentsPage(ctx: PageContext, payments: readonly PaymentView[]): string {
  return shell(
    ctx,
    "Payments",
    "/payments",
    `<h1>Payments</h1><p class="lede">Every row is a verified on-chain credit to your wallet. Open one to see its evidence.</p>${paymentTable(payments)}`,
  );
}

export function paymentDetailPage(
  ctx: PageContext,
  input: {
    payment: PaymentView;
    exception: ExceptionRow | null;
    valuations: readonly Record<string, unknown>[];
    journal: readonly JournalRow[];
    explorerUrl: string;
    solscanUrl: string;
    evidenceSha: string | null;
    evidenceCapturedAt: string | null;
  },
): string {
  const p = input.payment;
  const memoFlag = p.memo ? `<div class="banner" style="border-left-color:#c6d3e6;background:#eff3fa"><strong>Memo (untrusted data)</strong><div class="mono">${esc(p.memo)}</div><div class="note">Recorded verbatim as data. It is never read as an instruction.</div></div>` : "";
  return shell(
    ctx,
    `Payment ${shortKey(p.signature, 8, 8)}`,
    "/payments",
    `<h1>Payment</h1>
     <p class="lede mono">${esc(p.signature)}</p>
     ${memoFlag}
     <div class="grid">
       <div class="stat"><div class="k">Amount received</div><div class="v mono">${esc(p.amount_minor)}</div><div class="note">base units · ${p.mint_decimals} dp</div></div>
       <div class="stat"><div class="k">Valued</div><div class="v">${usd(p.value_cents)}</div><div class="note">${esc(p.valuation_reason ?? "not valued")}</div></div>
       <div class="stat"><div class="k">Allocated</div><div class="v">${usd(p.allocated_cents)}</div><div class="note">${p.invoice_number ? esc(p.invoice_number) : "unallocated"}</div></div>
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
     ${input.exception ? `<div class="card"><h2 style="margin-top:0">Exception</h2><p>${statusPill(input.exception.kind)} ${statusPill(input.exception.status)}</p><div class="mono note">${esc(input.exception.detail_json)}</div><p><a href="/exceptions">Back to queue</a></p></div>` : ""}
     <div class="card">
       <h2 style="margin-top:0">Valuation attempts</h2>
       ${input.valuations.length === 0 ? `<div class="empty">No valuation attempts recorded.</div>` : `<table><thead><tr><th>#</th><th>Status</th><th>Reason</th><th>Value</th><th>Price</th><th>As of</th><th>Skew</th></tr></thead><tbody>${input.valuations
         .map((v) => `<tr><td>${esc(v.attempt)}</td><td>${statusPill(String(v.status))}</td><td class="mono">${esc(v.reason_code)}</td><td>${usd(v.value_cents as number | null)}</td><td class="mono">${esc(v.price_usd_micros ?? "—")}</td><td class="mono">${v.price_as_of_unix ? esc(isoTime(Number(v.price_as_of_unix))) : "—"}</td><td class="mono">${esc(v.skew_seconds ?? "—")}s</td></tr>`)
         .join("")}</tbody></table>`}
     </div>
     <div class="card">
       <h2 style="margin-top:0">Journal</h2>
       <table><thead><tr><th>When</th><th>Action</th><th>Detail</th></tr></thead><tbody>${input.journal
         .map((row) => `<tr><td class="note">${esc(row.created_at)}</td><td class="mono">${esc(row.action)}</td><td class="mono note">${esc(row.detail_json)}</td></tr>`)
         .join("")}</tbody></table>
     </div>`,
  );
}

export function exceptionsPage(ctx: PageContext, exceptions: readonly ExceptionRow[], payments: readonly PaymentView[]): string {
  const byId = new Map(payments.map((p) => [p.id, p] as const));
  return shell(
    ctx,
    "Exceptions",
    "/exceptions",
    `<h1>Exceptions</h1><p class="lede">Payments LedgerHound will not decide alone: unreferenced, unsupported, unpriced or overpaid.</p>
     ${exceptions.length === 0 ? `<div class="card empty">Nothing needs attention.</div>` : `<div class="card" style="padding:0"><table><thead><tr><th>Kind</th><th>Signature</th><th>Value</th><th>Reason codes</th><th>Opened</th></tr></thead><tbody>${exceptions
       .map((exception) => {
         const payment = byId.get(exception.payment_id);
         return `<tr><td>${statusPill(exception.kind)}</td><td>${payment ? `<a href="/payments/${esc(payment.id)}" class="mono">${esc(shortKey(payment.signature, 8, 8))}</a>` : `<span class="mono">${esc(exception.payment_id)}</span>`}</td><td>${usd(payment?.value_cents ?? null)}</td><td class="mono note">${esc(exception.reason_codes_json)}</td><td class="note">${esc(exception.opened_at)}</td></tr>`;
       })
       .join("")}</tbody></table></div>`}`,
  );
}

export function journalPage(ctx: PageContext, journal: readonly JournalRow[]): string {
  return shell(
    ctx,
    "Journal",
    "/journal",
    `<h1>Reconciliation journal</h1><p class="lede">Append-only. Every accounting action, in order, with the evidence it relied on.</p>
     ${journal.length === 0 ? `<div class="card empty">Empty.</div>` : `<div class="card" style="padding:0"><table><thead><tr><th>#</th><th>When</th><th>Entity</th><th>Action</th><th>Detail</th></tr></thead><tbody>${journal
       .map((row) => `<tr><td class="mono">${row.seq}</td><td class="note">${esc(row.created_at)}</td><td class="mono note">${esc(row.entity_type)}:${esc(shortKey(row.entity_id, 10, 6))}</td><td class="mono">${esc(row.action)}</td><td class="mono note" style="max-width:520px;word-break:break-all">${esc(row.detail_json)}</td></tr>`)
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
    "/agent",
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
}): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pay ${esc(input.invoiceNumber)} · ${esc(input.merchantName)}</title>
<style>${publicCss()}</style></head><body>
<main class="pay">
  <p class="eyebrow">${esc(input.merchantName)} · ${esc(input.network)}</p>
  <h1>${usd(input.outstandingCents > 0 ? input.outstandingCents : input.amountDueCents)}</h1>
  <p class="sub">${esc(input.invoiceNumber)} · <span class="pill">${esc(input.status)}</span></p>
  <div class="qr"><img src="${esc(input.qrPath)}" alt="QR code for the Solana Pay request" width="210" height="210"></div>
  <p class="note">Scan with a Solana wallet, or copy the request:</p>
  <code class="uri">${esc(input.solanaPayUri)}</code>
  <p class="note">Paying in: ${esc(input.acceptedMints.join(", "))}</p>
  <footer>Payment goes directly to the merchant's wallet. LedgerHound never holds funds.</footer>
</main></body></html>`;
}

function publicCss(): string {
  return `
:root{--ink:#12100e;--muted:#6b645c;--line:#e2ddd6;--bg:#faf8f5}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 ui-sans-serif,-apple-system,"Segoe UI",sans-serif}
.pay{max-width:520px;margin:0 auto;padding:48px 22px}
.eyebrow{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:0 0 6px}
h1{font-size:40px;letter-spacing:-.03em;margin:0 0 6px}
.sub{color:var(--muted);margin:0 0 26px}
.pill{display:inline-block;padding:1px 8px;border-radius:999px;border:1px solid var(--line);font-size:12px;font-weight:600}
.qr{background:#fff;border:1px solid var(--line);border-radius:14px;padding:16px;display:inline-block;margin-bottom:20px}
.note{color:var(--muted);font-size:13px;margin:12px 0 6px}
.uri{display:block;background:#fff;border:1px solid var(--line);border-radius:10px;padding:12px;font-family:ui-monospace,Menlo,monospace;font-size:12px;word-break:break-all}
footer{margin-top:32px;padding-top:16px;border-top:1px solid var(--line);color:var(--muted);font-size:12px}
`;
}

export function loginPage(error?: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · LedgerHound</title>
<style>body{margin:0;background:#faf8f5;color:#12100e;font:15px/1.55 ui-sans-serif,-apple-system,sans-serif}
main{max-width:380px;margin:0 auto;padding:70px 22px}
h1{font-size:22px;margin:0 0 14px}
label{display:block;font-size:13px;font-weight:600;margin:14px 0 5px}
input{width:100%;padding:10px;border:1px solid #e2ddd6;border-radius:8px;font:inherit}
button{margin-top:16px;width:100%;padding:10px;border-radius:8px;border:1px solid #1f5f4b;background:#1f5f4b;color:#fff;font:inherit;font-weight:600;cursor:pointer}
.err{color:#a3242a;font-size:13px;margin-top:12px}
.note{color:#6b645c;font-size:12px;margin-top:18px}</style></head>
<body><main><h1>LedgerHound admin</h1>
<form method="post" action="/login"><label for="token">Admin token</label>
<input id="token" name="token" type="password" autocomplete="current-password" required>
<button type="submit">Sign in</button></form>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<p class="note">Write access requires the token configured for this deployment. Public payment pages do not.</p></main></body></html>`;
}

export function errorPage(status: number, message: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${status} · LedgerHound</title>
<style>body{margin:0;background:#faf8f5;color:#12100e;font:15px/1.55 ui-sans-serif,-apple-system,sans-serif}main{max-width:520px;margin:0 auto;padding:80px 22px}</style></head>
<body><main><h1>${status}</h1><p>${esc(message)}</p><p><a href="/">Back to LedgerHound</a></p></main></body></html>`;
}
