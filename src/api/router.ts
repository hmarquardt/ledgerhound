/**
 * HTTP surface.
 *
 * Access rules:
 *   - public: the payment request page, its QR image, health and version;
 *   - admin (token via cookie or bearer): every other page and every write.
 * There is no public write path and no way to sign a transaction from here.
 */

import { all, first } from "../db/d1.ts";
import type { D1Like } from "../db/d1.ts";
import {
  conservation,
  countOpenExceptions,
  getEvidence,
  getException,
  getInvoice,
  getInvoiceByReference,
  getPayment,
  listCustomers,
  listExceptions,
  listInvoices,
  listJournal,
  listPayments,
  listValuations,
} from "../db/queries.ts";
import type { ExceptionRow, InvoiceRow, JournalRow, PaymentView } from "../db/rows.ts";
import { insertCustomer, insertInvoice, recordToolCall } from "../db/store.ts";
import { explorerUrl, solscanUrl } from "../core/solana.ts";
import { parseDecimal } from "../core/money.ts";
import { deriveInvoiceReference } from "../core/refs.ts";
import { invokeTool, toolManifest } from "../agent/tools.ts";
import type { ToolContext } from "../agent/types.ts";
import { decideProposal } from "../agent/investigation/approval.ts";
import { runSweep } from "../agent/investigation/service.ts";
import { getProposalForInvestigation, inferenceUsageRollup, listInvestigations } from "../db/investigations.ts";
import { investigationDetailView, investigationsView } from "./investigationViews.ts";
import { runPipeline } from "../pipeline/run.ts";
import type { Services } from "../worker/services.ts";
import { ConfigError } from "../worker/settings.ts";
import { esc, shortKey, usd } from "./html.ts";
import {
  agentPage,
  errorPage,
  exceptionsPage,
  invoiceDetailPage,
  invoicesPage,
  journalPage,
  loginPage,
  newInvoicePage,
  overviewPage,
  paymentDetailPage,
  paymentsPage,
  publicPayPage,
} from "./pages.ts";
import type { PageContext } from "./pages.ts";
import { qrSvg } from "./qr.ts";

const COOKIE = "lh_admin";

function html(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

function isAdmin(request: Request, services: Services): boolean {
  const expected = services.settings.adminToken;
  if (!expected) return false;
  const bearer = request.headers.get("authorization");
  if (bearer && bearer.startsWith("Bearer ") && timingSafeEqual(bearer.slice(7), expected)) return true;
  const cookie = readCookie(request, COOKIE);
  return cookie !== null && timingSafeEqual(cookie, expected);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Decodes a path segment, refusing anything that could escape its own segment. A malformed
 * escape sequence is returned unchanged so the lookup simply fails instead of throwing.
 */
function safeDecode(segment: string): string {
  try {
    const decoded = decodeURIComponent(segment);
    return decoded.includes("/") ? segment : decoded;
  } catch {
    return segment;
  }
}

function pageContext(services: Services, admin: boolean): PageContext {
  return {
    merchantName: services.settings.merchantName,
    network: services.settings.network,
    admin,
    walletAddress: services.settings.walletAddress,
  };
}

function paymentRequestUri(services: Services, invoice: InvoiceRow): string {
  const mint = (JSON.parse(invoice.accepted_mints_json) as string[])[0] ?? "native:SOL";
  const outstanding = Math.max(invoice.amount_due_cents - invoice.paid_cents, 0) / 100;
  const params = new URLSearchParams();
  params.set("amount", outstanding.toFixed(2));
  if (mint !== "native:SOL") params.set("spl-token", mint.replace("spl:", ""));
  params.set("reference", invoice.reference);
  params.set("label", services.settings.merchantName);
  params.set("message", `${invoice.invoice_number} · ${invoice.memo_label}`);
  return `solana:${services.settings.walletAddress}?${params.toString()}`;
}

export async function handleRequest(request: Request, services: Services): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  const admin = isAdmin(request, services);

  try {
    if (path === "/api/health") {
      return json({ ok: true, network: services.settings.network, merchant: services.settings.merchantId });
    }
    if (path === "/api/version") {
      return json({
        app: "ledgerhound",
        version: "0.2.0-phase2",
        policyId: services.settings.policy.policyId,
        network: services.settings.network,
        ingestEnabled: services.settings.ingestEnabled,
        coingeckoConfigured: services.coingecko !== null,
        investigationsEnabled: services.settings.investigationsEnabled,
        modelProviderConfigured: services.provider.configured,
        model: services.settings.openRouterModel,
      });
    }

    // --- public ---------------------------------------------------------
    const payMatch = /^\/pay\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
    if (payMatch && method === "GET") {
      const invoice = await getInvoiceByReference(services.db, payMatch[1] as string);
      if (!invoice) return html(errorPage(404, "No payment request with that reference."), 404);
      return html(
        publicPayPage({
          merchantName: services.settings.merchantName,
          network: services.settings.network,
          invoiceNumber: invoice.invoice_number,
          amountDueCents: invoice.amount_due_cents,
          outstandingCents: Math.max(invoice.amount_due_cents - invoice.paid_cents, 0),
          status: invoice.status,
          solanaPayUri: paymentRequestUri(services, invoice),
          qrPath: `/pay/${invoice.reference}/qr.svg`,
          acceptedMints: JSON.parse(invoice.accepted_mints_json) as string[],
        }),
      );
    }

    const qrMatch = /^\/pay\/([1-9A-HJ-NP-Za-km-z]{32,44})\/qr\.svg$/.exec(path);
    if (qrMatch && method === "GET") {
      const invoice = await getInvoiceByReference(services.db, qrMatch[1] as string);
      if (!invoice) return new Response("not found", { status: 404 });
      return new Response(qrSvg(paymentRequestUri(services, invoice)), {
        headers: { "content-type": "image/svg+xml", "cache-control": "no-store" },
      });
    }

    if (path === "/login" || path === "/logout") {
      if (path === "/login" && method === "GET") return html(loginPage());
      if (path === "/login" && method === "POST") {
        const form = new URLSearchParams(await request.text());
        const token = form.get("token") ?? "";
        const expected = services.settings.adminToken;
        if (!expected) return html(loginPage("No admin token is configured for this deployment."), 403);
        if (!timingSafeEqual(token, expected)) return html(loginPage("That token is not correct."), 401);
        return new Response(null, {
          status: 303,
          headers: {
            location: "/",
            "set-cookie": `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200`,
          },
        });
      }
      if (path === "/logout") {
        return new Response(null, {
          status: 303,
          headers: { location: "/", "set-cookie": `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` },
        });
      }
    }

    if (!admin) {
      if (path.startsWith("/api/")) return json({ error: "unauthorized" }, 401);
      return html(loginPage("Sign in to view the merchant workspace."), 401);
    }

    // --- admin pages ----------------------------------------------------
    if (path === "/" && method === "GET") return html(await overviewView(services));
    if (path === "/invoices" && method === "GET") {
      const merchant = await services.merchantPromise;
      return html(invoicesPage(pageContext(services, true), await listInvoices(services.db, merchant.id, 100)));
    }
    if (path === "/invoices/new" && method === "GET") return html(await newInvoiceView(services));
    if (path === "/invoices" && method === "POST") return createInvoice(request, services);
    const invoiceMatch = /^\/invoices\/([A-Za-z0-9:_-]{3,120})$/.exec(path);
    if (invoiceMatch && method === "GET") return invoiceDetailView(services, invoiceMatch[1] as string);
    if (path === "/payments" && method === "GET") {
      const merchant = await services.merchantPromise;
      return html(paymentsPage(pageContext(services, true), await listPayments(services.db, merchant.id, 100)));
    }
    const paymentMatch = /^\/payments\/([A-Za-z0-9:_-]{3,160})$/.exec(path);
    if (paymentMatch && method === "GET") return paymentDetailView(services, paymentMatch[1] as string);
    if (path === "/exceptions" && method === "GET") return html(await exceptionsView(services));
    if (path === "/investigations" && method === "GET") {
      return html(await investigationsView(services, pageContext(services, true)));
    }
    // Investigation ids contain ':' because they are derived from exception and payment
    // keys. A browser may percent-encode those, so the segment is decoded before use —
    // otherwise a legitimate id 404s depending on how the link was written.
    const investigationMatch = /^\/investigations\/([A-Za-z0-9:._%-]{3,300})$/.exec(path);
    if (investigationMatch && method === "GET") {
      const investigationId = safeDecode(investigationMatch[1] as string);
      const view = await investigationDetailView(services, pageContext(services, true), investigationId);
      if (!view.found) return html(errorPage(404, "Investigation not found."), 404);
      return html(view.html);
    }
    const decisionMatch = /^\/investigations\/([A-Za-z0-9:._%-]{3,300})\/decision$/.exec(path);
    if (decisionMatch && method === "POST") {
      return decideFromForm(request, services, safeDecode(decisionMatch[1] as string));
    }
    if (path === "/journal" && method === "GET") return html(await journalView(services));
    if (path === "/agent" && method === "GET") return html(await agentView(services));

    // --- admin API ------------------------------------------------------
    if (path === "/api/ingest" && method === "POST") {
      if (!services.settings.ingestEnabled) return json({ error: "ingestion disabled" }, 409);
      const merchant = await services.merchantPromise;
      // Deterministic interruption testing. Only honoured when the deployment opts
      // in via INGEST_DEBUG_OVERRIDES=1 (never set in production), so an operator can
      // stop a run mid-pipeline and prove that recovery is clean.
      const debugAllowed = services.settings.ingestDebugOverrides;
      const overrideRpc = debugAllowed ? Number(url.searchParams.get("maxRpcCalls") ?? "") : NaN;
      const overridePrice = debugAllowed ? Number(url.searchParams.get("maxPriceCalls") ?? "") : NaN;
      const summary = await runPipeline(
        {
          db: services.db,
          rpc: services.rpc,
          rpcEndpoint: services.settings.rpcEndpoint,
          coingecko: services.coingecko,
          merchant,
          policy: services.settings.policy,
          limits: {
            maxRpcCalls: Number.isInteger(overrideRpc) && overrideRpc > 0 ? overrideRpc : services.settings.maxRpcCallsPerRun,
            maxPriceCalls:
              Number.isInteger(overridePrice) && overridePrice > 0 ? overridePrice : services.settings.maxPriceCallsPerRun,
          },
        },
        "manual",
      );
      if (request.headers.get("accept")?.includes("text/html")) {
        return new Response(null, { status: 303, headers: { location: "/" } });
      }
      return json(summary);
    }
    if (path === "/api/agent/tools" && method === "GET") return json({ tools: toolManifest() });
    // Operator-triggered autonomous pass: identical to what the scheduler runs.
    if (path === "/api/investigations/run" && method === "POST") {
      const idempotencyKey = request.headers.get("idempotency-key");
      const sweep = await runSweep(services);
      const acceptsHtml = request.headers.get("accept")?.includes("text/html");
      if (acceptsHtml) return new Response(null, { status: 303, headers: { location: "/investigations" } });
      return json({ ...sweep, idempotencyKey }, 200);
    }
    if (path === "/api/investigations-json" && method === "GET") {
      const merchant = await services.merchantPromise;
      const rows = await listInvestigations(services.db, merchant.id, 100);
      const usage = await inferenceUsageRollup(services.db);
      return json({
        model: services.settings.openRouterModel,
        providerConfigured: services.provider.configured,
        inference: usage,
        investigations: rows.map((row) => ({
          id: row.id,
          state: row.state,
          exceptionId: row.exception_id,
          paymentId: row.payment_id,
          trigger: row.trigger,
          attempts: row.attempts,
          turnsUsed: row.turns_used,
          toolCallsUsed: row.tool_calls_used,
          priceCallsUsed: row.price_calls_used,
          costMicros: row.cost_micros,
          disposition: row.disposition,
          deferReason: row.defer_reason,
          error: row.error,
          createdAt: row.created_at,
          finishedAt: row.finished_at,
        })),
      });
    }
    // Machine-readable trace of one investigation: the timeline, the finding, the
    // proposal and the evidence, exactly as persisted.
    const traceMatch = /^\/api\/investigations\/([A-Za-z0-9:._%-]{3,300})\.json$/.exec(path);
    if (traceMatch && method === "GET") {
      const merchant = await services.merchantPromise;
      const trace = await investigationTrace(services, merchant.id, safeDecode(traceMatch[1] as string));
      if (!trace) return json({ error: "not found" }, 404);
      return json(trace);
    }
    if (path === "/api/agent/invoke" && method === "POST") {
      const body = (await request.json()) as { tool?: string; args?: unknown };
      if (!body.tool) return json({ error: "tool is required" }, 400);
      const ctx = await toolContext(services);
      const outcome = await invokeTool(ctx, body.tool, body.args ?? {});
      return json({ result: outcome.result, audit: outcome.record }, outcome.result.ok ? 200 : 400);
    }
    // Machine-readable read endpoints for tooling and the agent harness.
    if (path === "/api/payments-json" && method === "GET") {
      const merchant = await services.merchantPromise;
      const rows = await listPayments(services.db, merchant.id, 200);
      return json({
        payments: rows.map((p) => ({
          id: p.id,
          signature: p.signature,
          mint: p.mint,
          amountMinor: p.amount_minor,
          valueCents: p.value_cents,
          state: p.state,
          invoiceNumber: p.invoice_number,
          blockTime: p.block_time,
        })),
      });
    }
    if (path === "/api/exceptions-json" && method === "GET") {
      const merchant = await services.merchantPromise;
      const exceptions = await listExceptions(services.db, merchant.id);
      const payments = await listPayments(services.db, merchant.id, 200);
      return json({
        exceptions: exceptions.map((e) => ({
          id: e.id,
          kind: e.kind,
          status: e.status,
          paymentId: e.payment_id,
          reasonCodes: JSON.parse(e.reason_codes_json),
          openedAt: e.opened_at,
        })),
        payments: payments.map((p) => ({ id: p.id, signature: p.signature, mint: p.mint, valueCents: p.value_cents })),
      });
    }

    if (path === "/api/status" && method === "GET") {
      const merchant = await services.merchantPromise;
      return json(await conservation(services.db, merchant.id));
    }

    // --- exports --------------------------------------------------------
    if (path.startsWith("/export/") && method === "GET") return exportCsv(services, path.slice(8));

    return html(errorPage(404, "Not found."), 404);
  } catch (error) {
    if (error instanceof ConfigError) {
      return html(errorPage(500, `Configuration error: ${error.message}`), 500);
    }
    const message = error instanceof Error ? error.message : String(error);
    if (path.startsWith("/api/")) return json({ error: message }, 500);
    return html(errorPage(500, message), 500);
  }
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

async function overviewView(services: Services): Promise<string> {
  const merchant = await services.merchantPromise;
  const invoices = await listInvoices(services.db, merchant.id, 200);
  const payments = await listPayments(services.db, merchant.id, 200);
  const exceptions = await listExceptions(services.db, merchant.id);
  const stats = await conservation(services.db, merchant.id);
  const lastRun = await first<{ id: string; state: string; started_at: string; stats_json: string | null }>(
    services.db,
    `SELECT id, state, started_at, stats_json FROM ingest_runs ORDER BY started_at DESC LIMIT 1`,
  );
  const policy = services.settings.policy;
  const usingTestToken = policy.acceptedMints.some((mint) => mint.symbol !== "USDC" && mint.mint.kind === "spl");

  return overviewPage(pageContext(services, true), {
    stats: {
      invoices: invoices.length,
      open: invoices.filter((i) => i.status === "open" || i.status === "partially_paid").length,
      paid: invoices.filter((i) => i.status === "paid").length,
      payments: stats.payments,
      exceptions: exceptions.length,
      valuedCents: stats.valuedCents,
      allocatedCents: stats.allocatedCents,
      excessCents: stats.excessCents,
      conservationOk: stats.conservationOk,
    },
    invoices,
    payments,
    exceptions,
    lastRun: lastRun ?? null,
    usingTestToken,
  });
}

async function newInvoiceView(services: Services): Promise<string> {
  const merchant = await services.merchantPromise;
  const count = await first<{ c: number }>(services.db, `SELECT COUNT(*) AS c FROM invoices WHERE merchant_id = ?`, merchant.id);
  const year = new Date().getUTCFullYear();
  return newInvoicePage(pageContext(services, true), {
    acceptedMints: services.settings.policy.acceptedMints.map((mint) =>
      mint.mint.kind === "native" ? "native:SOL" : `spl:${mint.mint.address}`,
    ),
    defaultToleranceCents: Number(services.settings.policy.defaultSettlementToleranceCents),
    nextNumber: `INV-${year}-${String((count?.c ?? 0) + 1).padStart(4, "0")}`,
  });
}

async function readBody(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const parsed = (await request.json()) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) out[key] = String(value ?? "");
    return out;
  }
  const form = new URLSearchParams(await request.text());
  const out: Record<string, string> = {};
  for (const [key, value] of form.entries()) out[key] = value;
  return out;
}

async function createInvoice(request: Request, services: Services): Promise<Response> {
  const merchant = await services.merchantPromise;
  const body = await readBody(request);
  const wantsHtml = !(request.headers.get("content-type") ?? "").includes("application/json");

  const invoiceNumber = (body.invoiceNumber ?? "").trim();
  const amount = (body.amount ?? "").trim();
  const memoLabel = (body.memoLabel ?? "").trim();
  const dueAt = (body.dueAt ?? "").trim();
  const acceptedMint = (body.acceptedMints ?? "").trim();
  const toleranceRaw = (body.toleranceCents ?? "0").trim();

  const fail = (message: string): Response => {
    if (wantsHtml) {
      return html(
        newInvoicePage(pageContext(services, true), {
          acceptedMints: services.settings.policy.acceptedMints.map((mint) =>
            mint.mint.kind === "native" ? "native:SOL" : `spl:${mint.mint.address}`,
          ),
          defaultToleranceCents: Number(services.settings.policy.defaultSettlementToleranceCents),
          nextNumber: invoiceNumber || "INV-0001",
          error: message,
        }),
        400,
      );
    }
    return json({ error: message }, 400);
  };

  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,39}$/.test(invoiceNumber)) return fail("invoice number must be 3–40 characters of letters, digits, dot, dash or underscore");
  if (!memoLabel) return fail("a description is required");
  let amountCents: bigint;
  try {
    amountCents = parseDecimal(amount, 2, "reject");
  } catch {
    return fail("amount must be a positive USD value with at most 2 decimals");
  }
  if (amountCents <= 0n) return fail("amount must be greater than zero");
  if (!/^[0-9]{1,6}$/.test(toleranceRaw)) return fail("tolerance must be a whole number of cents");
  const tolerance = BigInt(toleranceRaw);
  if (tolerance > 5000n) return fail("tolerance cannot exceed 5000 cents");

  const allowedMints = services.settings.policy.acceptedMints.map((mint) =>
    mint.mint.kind === "native" ? "native:SOL" : `spl:${mint.mint.address}`,
  );
  const mint = acceptedMint || (allowedMints[0] as string);
  if (!allowedMints.includes(mint)) return fail("that asset is not accepted by the merchant policy");

  const reference = await deriveInvoiceReference({
    network: services.settings.network,
    merchantId: merchant.id,
    invoiceNumber,
  });
  const id = `inv:${merchant.id}:${invoiceNumber}`;
  const now = services.nowIso();
  try {
    await insertInvoice(services.db, {
      id,
      merchantId: merchant.id,
      customerId: body.customerId ?? null,
      invoiceNumber,
      amountDueCents: amountCents,
      reference,
      acceptedMints: [mint],
      memoLabel,
      settlementToleranceCents: tolerance,
      issuedAt: now,
      dueAt: dueAt ? `${dueAt}T00:00:00.000Z` : null,
      now,
    });
  } catch (error) {
    return fail(`could not create invoice: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (wantsHtml) return new Response(null, { status: 303, headers: { location: `/invoices/${encodeURIComponent(id)}` } });
  return json({ id, invoiceNumber, reference, amountCents: amountCents.toString() }, 201);
}

async function invoiceDetailView(services: Services, invoiceId: string): Promise<Response> {
  const merchant = await services.merchantPromise;
  const invoice = await getInvoice(services.db, invoiceId);
  if (!invoice || invoice.merchant_id !== merchant.id) return html(errorPage(404, "Invoice not found."), 404);
  const payments = (await listPayments(services.db, merchant.id, 200)).filter((p) => p.invoice_id === invoice.id);
  const origin = services.settings.publicBaseUrl ?? "";
  return html(
    invoiceDetailPage(pageContext(services, true), {
      invoice,
      payments,
      payUrl: `${origin}/pay/${invoice.reference}`,
      solanaPayUri: paymentRequestUri(services, invoice),
      qrPath: `/pay/${invoice.reference}/qr.svg`,
    }),
  );
}

async function paymentDetailView(services: Services, paymentId: string): Promise<Response> {
  const merchant = await services.merchantPromise;
  const payment = await getPayment(services.db, paymentId);
  if (!payment || payment.merchant_id !== merchant.id) return html(errorPage(404, "Payment not found."), 404);
  const exceptionRows = await all<ExceptionRow>(
    services.db,
    `SELECT * FROM exceptions WHERE payment_id = ? ORDER BY opened_at DESC LIMIT 1`,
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
  return html(
    paymentDetailPage(pageContext(services, true), {
      payment,
      exception: exceptionRows[0] ?? null,
      valuations: await listValuations(services.db, payment.id),
      journal,
      explorerUrl: explorerUrl(payment.network as "devnet" | "mainnet-beta", payment.signature),
      solscanUrl: solscanUrl(payment.network as "devnet" | "mainnet-beta", payment.signature),
      evidenceSha: evidence?.payload_sha256 ?? null,
      evidenceCapturedAt: evidence?.captured_at ?? null,
    }),
  );
}

async function exceptionsView(services: Services): Promise<string> {
  const merchant = await services.merchantPromise;
  const exceptions = await listExceptions(services.db, merchant.id);
  const payments = await listPayments(services.db, merchant.id, 200);
  return exceptionsPage(pageContext(services, true), exceptions, payments);
}

async function journalView(services: Services): Promise<string> {
  const merchant = await services.merchantPromise;
  return journalPage(pageContext(services, true), await listJournal(services.db, merchant.id, 200));
}

async function agentView(services: Services): Promise<string> {
  const calls = await all<{
    at: string;
    tool: string;
    ok: number;
    error: string | null;
    result_digest: string;
    evidence_refs_json: string;
    proposal_json: string | null;
  }>(services.env.DB, `SELECT at, tool, ok, error, result_digest, evidence_refs_json, proposal_json FROM agent_tool_calls ORDER BY at DESC LIMIT 50`);
  return agentPage(pageContext(services, true), {
    tools: toolManifest().map((tool) => ({
      name: tool.name,
      description: tool.description,
      spendsApiCredits: tool.spendsApiCredits,
    })),
    calls,
  });
}

async function toolContext(services: Services): Promise<ToolContext> {
  const merchant = await services.merchantPromise;
  return {
    db: services.db,
    merchant,
    policy: services.settings.policy,
    coingecko: services.coingecko,
    rpc: services.rpc,
    nowIso: services.nowIso,
    budget: { priceCalls: 0, maxPriceCalls: 3 },
    runId: null,
    audit: (entry) => recordToolCall(services.db, entry),
  };
}

function csvValue(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toCsv(rows: readonly Record<string, unknown>[], columns: readonly string[]): string {
  const header = columns.join(",");
  const body = rows.map((row) => columns.map((column) => csvValue(row[column])).join(",")).join("\n");
  return `${header}\n${body}\n`;
}

async function exportCsv(services: Services, name: string): Promise<Response> {
  const merchant = await services.merchantPromise;
  const respond = (csv: string, filename: string) =>
    new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      },
    });

  if (name === "invoices.csv") {
    const rows = await all<Record<string, unknown>>(
      services.db,
      `SELECT invoice_number, status, amount_due_cents, paid_cents, tolerance_applied_cents,
              settlement_tolerance_cents, currency, reference, issued_at, due_at, settled_at
         FROM invoices WHERE merchant_id = ? ORDER BY issued_at`,
      merchant.id,
    );
    const shaped = rows.map((row) => ({
      ...row,
      amount_due_usd: usd(Number(row.amount_due_cents)),
      paid_usd: usd(Number(row.paid_cents)),
    }));
    return respond(
      toCsv(shaped, ["invoice_number", "status", "amount_due_cents", "amount_due_usd", "paid_cents", "paid_usd", "tolerance_applied_cents", "settlement_tolerance_cents", "currency", "reference", "issued_at", "due_at", "settled_at"]),
      "ledgerhound-invoices.csv",
    );
  }
  if (name === "payments.csv") {
    const rows = await all<Record<string, unknown>>(
      services.db,
      `SELECT p.signature, p.transfer_index, p.ingest_key, p.network, p.mint, p.mint_decimals, p.amount_minor,
              p.confirmation_status, p.slot, p.block_time, p.value_cents, p.valuation_reason, p.state,
              a.amount_cents AS allocated_cents, p.value_cents - COALESCE(a.amount_cents,0) AS excess_cents,
              i.invoice_number, v.source AS price_source, v.price_as_of_unix, v.skew_seconds
         FROM payments p
         LEFT JOIN allocations a ON a.payment_id = p.id
         LEFT JOIN invoices i ON i.id = a.invoice_id
         LEFT JOIN valuations v ON v.payment_id = p.id
        WHERE p.merchant_id = ?
        ORDER BY p.block_time, p.slot, p.transfer_index`,
      merchant.id,
    );
    return respond(
      toCsv(rows, ["signature", "transfer_index", "ingest_key", "network", "mint", "mint_decimals", "amount_minor", "confirmation_status", "slot", "block_time", "value_cents", "valuation_reason", "state", "allocated_cents", "excess_cents", "invoice_number", "price_source", "price_as_of_unix", "skew_seconds"]),
      "ledgerhound-payments.csv",
    );
  }
  if (name === "journal.csv") {
    const rows = await all<Record<string, unknown>>(
      services.db,
      `SELECT seq, created_at, entity_type, entity_id, action, detail_json FROM journal WHERE merchant_id = ? ORDER BY seq`,
      merchant.id,
    );
    return respond(toCsv(rows, ["seq", "created_at", "entity_type", "entity_id", "action", "detail_json"]), "ledgerhound-journal.csv");
  }
  if (name === "exceptions.csv") {
    const rows = await all<Record<string, unknown>>(
      services.db,
      `SELECT e.id, e.kind, e.status, e.reason_codes_json, e.opened_at, p.signature, p.value_cents, p.mint
         FROM exceptions e JOIN payments p ON p.id = e.payment_id
        WHERE e.merchant_id = ? ORDER BY e.opened_at`,
      merchant.id,
    );
    return respond(toCsv(rows, ["id", "kind", "status", "reason_codes_json", "opened_at", "signature", "value_cents", "mint"]), "ledgerhound-exceptions.csv");
  }
  return json({ error: "unknown export" }, 404);
}

export const __testables = { paymentRequestUri, isAdmin, timingSafeEqual, csvValue, safeDecode };

/**
 * Applies an operator decision from the investigation page.
 *
 * The caller is already authenticated as the admin (the page is behind the token), and
 * the self-declared name is recorded next to that fact rather than instead of it. The
 * accounting effect is decided by `decideProposal`, not by this function.
 */
async function decideFromForm(request: Request, services: Services, investigationId: string): Promise<Response> {
  const merchant = await services.merchantPromise;
  const proposal = await getProposalForInvestigation(services.db, investigationId);
  if (!proposal || proposal.merchant_id !== merchant.id) return html(errorPage(404, "No proposal for that investigation."), 404);

  const body = await readBody(request);
  const decision = body.decision === "approved" ? "approved" : body.decision === "rejected" ? "rejected" : null;
  if (!decision) return html(errorPage(400, "A decision must be approve or reject."), 400);
  const name = (body.decidedBy ?? "").trim();
  if (name.length < 3) return html(errorPage(400, "Your name is required so the decision can be attributed."), 400);

  const result = await decideProposal({
    db: services.db,
    merchantId: merchant.id,
    proposalId: proposal.id,
    decision,
    decidedBy: `operator:${name}`.slice(0, 120),
    note: (body.note ?? "").trim().slice(0, 400) || null,
    policy: services.settings.policy,
    now: services.nowIso(),
  });

  if (!result.ok) {
    const explanation =
      result.reason === "already_decided"
        ? "This proposal has already been decided. Nothing was changed."
        : `The decision was not applied: ${result.reason}. Nothing was credited.`;
    return html(errorPage(409, explanation), 409);
  }

  return new Response(null, {
    status: 303,
    headers: { location: `/investigations/${encodeURIComponent(investigationId)}` },
  });
}

/**
 * The persisted trace of one investigation, for tooling and for the report.
 *
 * Deliberately a projection of stored rows: if a step is not in the timeline it cannot
 * appear here, which is what lets a reader treat this as evidence rather than narrative.
 */
async function investigationTrace(services: Services, merchantId: string, investigationId: string): Promise<unknown | null> {
  const row = await first<Record<string, unknown>>(
    services.db,
    `SELECT * FROM investigations WHERE id = ? AND merchant_id = ?`,
    investigationId,
    merchantId,
  );
  if (!row) return null;
  const events = await all<Record<string, unknown>>(
    services.db,
    `SELECT seq, at, type, summary, detail_json FROM investigation_events WHERE investigation_id = ? ORDER BY seq`,
    investigationId,
  );
  const evidence = await all<Record<string, unknown>>(
    services.db,
    `SELECT id, at, kind, source_ref, endpoint, as_of_unix, payload_sha256 FROM investigation_evidence WHERE investigation_id = ? ORDER BY at`,
    investigationId,
  );
  const finding = await first<{ payload_json: string; schema_version: string; validated_at: string }>(
    services.db,
    `SELECT payload_json, schema_version, validated_at FROM findings WHERE investigation_id = ?`,
    investigationId,
  );
  const proposal = await first<Record<string, unknown>>(
    services.db,
    `SELECT * FROM proposals WHERE investigation_id = ?`,
    investigationId,
  );
  const decisions = await all<Record<string, unknown>>(
    services.db,
    `SELECT decision, decided_by, note, policy_id, gate_json, allocation_id, journal_id, at
       FROM proposal_decisions WHERE investigation_id = ? ORDER BY at`,
    investigationId,
  );
  const journal = await all<Record<string, unknown>>(
    services.db,
    `SELECT id, action, detail_json, created_at FROM journal WHERE entity_id = ? ORDER BY seq`,
    row.payment_id,
  );

  return {
    investigation: row,
    events,
    evidence,
    finding: finding ? { ...finding, payload: JSON.parse(finding.payload_json) as unknown } : null,
    proposal,
    decisions,
    journal,
  };
}
