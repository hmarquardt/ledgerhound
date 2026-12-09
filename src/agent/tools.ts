/**
 * Read-only investigation tools for the autonomous agent.
 *
 * Invariants this module exists to guarantee:
 *   * no tool writes to accounting tables — the agent investigates and proposes,
 *     the deterministic engine and a human decide;
 *   * every call is schema-validated, budgeted and appended to an audit trail;
 *   * every result carries evidence identifiers a reviewer can re-check;
 *   * tools never receive key material or signing capability.
 */

import { getMintInfo } from "../core/solana.ts";
import { findAcceptedMint } from "../core/policy.ts";
import { formatUsdCents } from "../core/money.ts";
import { sanitizeRpcEndpoint } from "../core/redact.ts";
import { all, first } from "../db/d1.ts";
import type { ExceptionRow, InvoiceRow, PaymentRow } from "../db/rows.ts";
import { getException, getInvoice, getPayment, listOpenInvoices } from "../db/queries.ts";
import { validateArgs } from "./validate.ts";
import type { Proposal, ToolContext, ToolDefinition, ToolResult } from "./types.ts";

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function evidenceRefsForPayment(payment: PaymentRow): string[] {
  return [
    `payment:${payment.id}`,
    `evidence:${payment.evidence_id}`,
    `tx:${payment.signature}`,
  ];
}

function usd(cents: number | null): string | null {
  return cents === null ? null : formatUsdCents(BigInt(cents));
}

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: "inspect_exception",
    description: "Read one open exception with the payment it refers to and the reason codes that raised it.",
    spendsApiCredits: false,
    inputSchema: {
      type: "object",
      properties: { exceptionId: { type: "string", description: "Exception id from the queue", minLength: 3, maxLength: 400 } },
      required: ["exceptionId"],
      additionalProperties: false,
    },
    async execute(ctx, args): Promise<ToolResult> {
      const exception = await getException(ctx.db, String(args.exceptionId));
      if (!exception) return { ok: false, tool: "inspect_exception", summary: "exception not found", data: null, evidenceRefs: [], error: "not_found" };
      const payment = await getPayment(ctx.db, exception.payment_id);
      return {
        ok: true,
        tool: "inspect_exception",
        summary: `${exception.kind} on ${payment?.signature ?? exception.payment_id}`,
        data: {
          exception: {
            id: exception.id,
            kind: exception.kind,
            status: exception.status,
            reasonCodes: JSON.parse(exception.reason_codes_json),
            detail: JSON.parse(exception.detail_json),
            openedAt: exception.opened_at,
          },
          payment: payment
            ? {
                id: payment.id,
                signature: payment.signature,
                mint: payment.mint,
                amountMinor: payment.amount_minor,
                valueCents: payment.value_cents,
                valueUsd: usd(payment.value_cents),
                blockTime: payment.block_time,
                referenceMatched: payment.reference_matched,
                memo: payment.memo,
              }
            : null,
        },
        evidenceRefs: payment ? evidenceRefsForPayment(payment) : [`exception:${exception.id}`],
      };
    },
  },
  {
    name: "get_invoice",
    description: "Read one invoice: amount due, amount paid, status, accepted mints and settlement tolerance.",
    spendsApiCredits: false,
    inputSchema: {
      type: "object",
      properties: {
        invoiceId: { type: "string", maxLength: 200 },
        invoiceNumber: { type: "string", maxLength: 60 },
      },
      additionalProperties: false,
    },
    async execute(ctx, args): Promise<ToolResult> {
      let row: InvoiceRow | null = null;
      if (args.invoiceId) row = await getInvoice(ctx.db, String(args.invoiceId));
      else if (args.invoiceNumber) {
        row = await first<InvoiceRow>(ctx.db, `SELECT * FROM invoices WHERE merchant_id = ? AND invoice_number = ?`, ctx.merchant.id, String(args.invoiceNumber));
      }
      if (!row) return { ok: false, tool: "get_invoice", summary: "invoice not found", data: null, evidenceRefs: [], error: "not_found" };
      return {
        ok: true,
        tool: "get_invoice",
        summary: `${row.invoice_number} · ${usd(row.amount_due_cents)} ${row.status}`,
        data: {
          id: row.id,
          invoiceNumber: row.invoice_number,
          status: row.status,
          amountDueCents: row.amount_due_cents,
          amountDueUsd: usd(row.amount_due_cents),
          paidCents: row.paid_cents,
          paidUsd: usd(row.paid_cents),
          outstandingCents: Math.max(row.amount_due_cents - row.paid_cents, 0),
          toleranceAppliedCents: row.tolerance_applied_cents,
          settlementToleranceCents: row.settlement_tolerance_cents,
          reference: row.reference,
          acceptedMints: JSON.parse(row.accepted_mints_json),
          issuedAt: row.issued_at,
          dueAt: row.due_at,
          settledAt: row.settled_at,
        },
        evidenceRefs: [`invoice:${row.id}`, `invoice-reference:${row.reference}`],
      };
    },
  },
  {
    name: "get_customer",
    description: "Read the customer record attached to an invoice, including known wallet addresses.",
    spendsApiCredits: false,
    inputSchema: {
      type: "object",
      properties: { customerId: { type: "string", minLength: 2, maxLength: 200 } },
      required: ["customerId"],
      additionalProperties: false,
    },
    async execute(ctx, args): Promise<ToolResult> {
      const customer = await first<{ id: string; display_name: string; email: string | null }>(
        ctx.db,
        `SELECT id, display_name, email FROM customers WHERE id = ? AND merchant_id = ?`,
        String(args.customerId),
        ctx.merchant.id,
      );
      if (!customer) return { ok: false, tool: "get_customer", summary: "customer not found", data: null, evidenceRefs: [], error: "not_found" };
      const wallets = await all<{ address: string; label: string | null }>(
        ctx.db,
        `SELECT address, label FROM customer_wallets WHERE customer_id = ? ORDER BY created_at`,
        customer.id,
      );
      return {
        ok: true,
        tool: "get_customer",
        summary: `${customer.display_name} · ${wallets.length} known wallet(s)`,
        data: { id: customer.id, displayName: customer.display_name, email: customer.email, wallets },
        evidenceRefs: [`customer:${customer.id}`],
      };
    },
  },
  {
    name: "get_transaction_evidence",
    description: "Read the immutable evidence captured for a payment: raw RPC payload digest, slot, block time, mint and amount.",
    spendsApiCredits: false,
    inputSchema: {
      type: "object",
      properties: { paymentId: { type: "string", maxLength: 160 } },
      required: ["paymentId"],
      additionalProperties: false,
    },
    async execute(ctx, args): Promise<ToolResult> {
      const payment = await getPayment(ctx.db, String(args.paymentId));
      if (!payment) return { ok: false, tool: "get_transaction_evidence", summary: "payment not found", data: null, evidenceRefs: [], error: "not_found" };
      const evidence = await first<{ id: string; payload_sha256: string; captured_at: string; source: string; rpc_endpoint: string | null }>(
        ctx.db,
        `SELECT id, payload_sha256, captured_at, source, rpc_endpoint FROM payment_evidence WHERE id = ?`,
        payment.evidence_id,
      );
      return {
        ok: true,
        tool: "get_transaction_evidence",
        summary: `${payment.signature} slot ${payment.slot} · ${payment.confirmation_status}`,
        data: {
          paymentId: payment.id,
          ingestKey: payment.ingest_key,
          signature: payment.signature,
          transferIndex: payment.transfer_index,
          slot: payment.slot,
          blockTime: payment.block_time,
          confirmationStatus: payment.confirmation_status,
          mint: payment.mint,
          mintDecimals: payment.mint_decimals,
          amountMinor: payment.amount_minor,
          fromOwner: payment.from_owner,
          toOwner: payment.to_owner,
          referenceMatched: payment.reference_matched,
          memoVerbatim: payment.memo,
          memoTrust: "untrusted_external_data",
          evidence: evidence
            ? {
                id: evidence.id,
                source: evidence.source,
                capturedAt: evidence.captured_at,
                sha256: evidence.payload_sha256,
                rpcEndpoint: evidence.rpc_endpoint ? sanitizeRpcEndpoint(evidence.rpc_endpoint) : null,
              }
            : null,
        },
        evidenceRefs: evidenceRefsForPayment(payment),
      };
    },
  },
  {
    name: "get_token_identity",
    description: "Resolve a mint on chain: decimals, supply, mint authority and freeze authority. Symbols are not trusted.",
    spendsApiCredits: false,
    inputSchema: {
      type: "object",
      properties: { mint: { type: "string", minLength: 32, maxLength: 48 } },
      required: ["mint"],
      additionalProperties: false,
    },
    async execute(ctx, args): Promise<ToolResult> {
      const mintKey = String(args.mint);
      const accepted = findAcceptedMint(ctx.policy, { kind: "spl", address: mintKey.replace("spl:", ""), decimals: 0, symbol: null });
      let onChain: Awaited<ReturnType<typeof getMintInfo>> = null;
      if (ctx.rpc && !mintKey.startsWith("native:")) {
        onChain = await getMintInfo(ctx.rpc, mintKey.replace("spl:", ""));
      }
      return {
        ok: true,
        tool: "get_token_identity",
        summary: `${mintKey} · ${accepted ? `accepted as ${accepted.symbol}` : "NOT accepted by policy"}`,
        data: {
          mint: mintKey,
          acceptedByPolicy: Boolean(accepted),
          valuationMethod: accepted?.method ?? null,
          priceAssetId: accepted?.priceAssetId ?? null,
          onChain: onChain
            ? { decimals: onChain.decimals, supply: onChain.supply, mintAuthority: onChain.mintAuthority, freezeAuthority: onChain.freezeAuthority, program: onChain.program }
            : null,
        },
        evidenceRefs: [`mint:${mintKey}`],
      };
    },
  },
  {
    name: "get_historical_price",
    description: "Fetch timestamped CoinGecko price evidence around a moment. Spends API credits; returns the samples actually received.",
    spendsApiCredits: true,
    inputSchema: {
      type: "object",
      properties: {
        assetId: { type: "string", minLength: 2, maxLength: 80, description: "CoinGecko coin id, e.g. solana" },
        aroundUnix: { type: "number", description: "Unix seconds to centre the window on" },
      },
      required: ["assetId", "aroundUnix"],
      additionalProperties: false,
    },
    async execute(ctx, args): Promise<ToolResult> {
      if (!ctx.coingecko) {
        return { ok: false, tool: "get_historical_price", summary: "market data unavailable", data: null, evidenceRefs: [], error: "CoinGecko is not configured" };
      }
      if (ctx.budget.priceCalls >= ctx.budget.maxPriceCalls) {
        return { ok: false, tool: "get_historical_price", summary: "price budget exhausted", data: null, evidenceRefs: [], error: "budget_exceeded" };
      }
      ctx.budget.priceCalls += 1;
      const around = Number(args.aroundUnix);
      try {
        const result = await ctx.coingecko.marketChartRange(String(args.assetId), Math.floor(around) - 900, Math.floor(around) + 900);
        return {
          ok: true,
          tool: "get_historical_price",
          summary: `${result.series.samples.length} samples at ${result.series.granularitySeconds}s granularity`,
          data: {
            assetId: result.series.assetId,
            endpoint: result.request.path,
            granularitySeconds: result.series.granularitySeconds,
            samples: result.series.samples.map((s) => ({ asOfUnix: s.asOfUnix, priceUsdMicros: s.priceUsdMicros.toString() })),
          },
          evidenceRefs: [`price:${result.series.assetId}:${around}`],
        };
      } catch (error) {
        return { ok: false, tool: "get_historical_price", summary: "price request failed", data: null, evidenceRefs: [], error: error instanceof Error ? error.message.slice(0, 200) : "unknown" };
      }
    },
  },
  {
    name: "get_market_quality",
    description: "Check whether a coin's market looks reliable for valuation (volume, market cap, 24h move). Spends API credits.",
    spendsApiCredits: true,
    inputSchema: {
      type: "object",
      properties: { assetId: { type: "string", minLength: 2, maxLength: 80 } },
      required: ["assetId"],
      additionalProperties: false,
    },
    async execute(ctx, args): Promise<ToolResult> {
      if (!ctx.coingecko) {
        return { ok: false, tool: "get_market_quality", summary: "market data unavailable", data: null, evidenceRefs: [], error: "CoinGecko is not configured" };
      }
      if (ctx.budget.priceCalls >= ctx.budget.maxPriceCalls) {
        return { ok: false, tool: "get_market_quality", summary: "price budget exhausted", data: null, evidenceRefs: [], error: "budget_exceeded" };
      }
      ctx.budget.priceCalls += 1;
      try {
        const detail = await ctx.coingecko.coinDetails(String(args.assetId));
        const volume = detail.totalVolumeUsd ?? 0;
        return {
          ok: true,
          tool: "get_market_quality",
          summary: volume >= 1_000_000 ? "liquid market" : "thin market — treat the price as weak evidence",
          data: {
            assetId: detail.assetId,
            totalVolumeUsd: detail.totalVolumeUsd,
            marketCapUsd: detail.marketCapUsd,
            priceChangePercentage24h: detail.priceChangePercentage24h,
            lastUpdated: detail.lastUpdated,
            assessment: volume >= 1_000_000 ? "liquid" : "thin",
          },
          evidenceRefs: [`market-quality:${detail.assetId}`],
        };
      } catch (error) {
        return { ok: false, tool: "get_market_quality", summary: "market quality request failed", data: null, evidenceRefs: [], error: error instanceof Error ? error.message.slice(0, 200) : "unknown" };
      }
    },
  },
  {
    name: "find_candidate_invoices",
    description: "List open invoices that could plausibly correspond to an unreferenced payment, using the policy's candidate window. Reports candidates; never matches them.",
    spendsApiCredits: false,
    inputSchema: {
      type: "object",
      properties: { paymentId: { type: "string", minLength: 3, maxLength: 300 } },
      required: ["paymentId"],
      additionalProperties: false,
    },
    async execute(ctx, args): Promise<ToolResult> {
      const payment = await getPayment(ctx.db, String(args.paymentId));
      if (!payment) return { ok: false, tool: "find_candidate_invoices", summary: "payment not found", data: null, evidenceRefs: [], error: "not_found" };
      if (payment.value_cents === null) {
        return { ok: true, tool: "find_candidate_invoices", summary: "payment is unvalued, so no candidates can be ranked", data: { candidates: [] }, evidenceRefs: evidenceRefsForPayment(payment) };
      }
      const window = Number(ctx.policy.unreferencedCandidateWindowCents);
      const open = await listOpenInvoices(ctx.db, ctx.merchant.id);
      const candidates = open
        .filter((invoice) => (JSON.parse(invoice.accepted_mints_json) as string[]).includes(payment.mint))
        .map((invoice) => {
          const outstanding = invoice.amount_due_cents - invoice.paid_cents;
          return { invoice, outstanding, delta: Math.abs(outstanding - (payment.value_cents as number)) };
        })
        .filter((entry) => entry.delta <= window)
        .sort((a, b) => a.delta - b.delta)
        .map((entry) => ({
          invoiceId: entry.invoice.id,
          invoiceNumber: entry.invoice.invoice_number,
          outstandingCents: entry.outstanding,
          outstandingUsd: usd(entry.outstanding),
          deltaCents: entry.delta,
          dueAt: entry.invoice.due_at,
        }));
      return {
        ok: true,
        tool: "find_candidate_invoices",
        summary: `${candidates.length} candidate(s) within ${window} cents`,
        data: { windowCents: window, paymentValueCents: payment.value_cents, candidates },
        evidenceRefs: evidenceRefsForPayment(payment),
      };
    },
  },
  {
    name: "evaluate_settlement_policy",
    description: "Dry-run the deterministic policy for allocating a payment to an invoice. Returns what the engine would decide; changes nothing.",
    spendsApiCredits: false,
    inputSchema: {
      type: "object",
      properties: {
        paymentId: { type: "string", minLength: 3, maxLength: 300 },
        invoiceId: { type: "string", minLength: 3, maxLength: 200 },
      },
      required: ["paymentId", "invoiceId"],
      additionalProperties: false,
    },
    async execute(ctx, args): Promise<ToolResult> {
      const payment = await getPayment(ctx.db, String(args.paymentId));
      const invoice = await getInvoice(ctx.db, String(args.invoiceId));
      if (!payment || !invoice) {
        return { ok: false, tool: "evaluate_settlement_policy", summary: "payment or invoice not found", data: null, evidenceRefs: [], error: "not_found" };
      }
      if (payment.value_cents === null) {
        return { ok: true, tool: "evaluate_settlement_policy", summary: "payment is unvalued: policy cannot be evaluated", data: { decidable: false, reason: payment.valuation_reason }, evidenceRefs: evidenceRefsForPayment(payment) };
      }
      const outstanding = Math.max(invoice.amount_due_cents - invoice.paid_cents, 0);
      const credit = Math.min(payment.value_cents, outstanding);
      const remaining = invoice.amount_due_cents - invoice.paid_cents - credit;
      const tolerance = invoice.settlement_tolerance_cents;
      const settles = remaining <= 0 || remaining <= tolerance;
      return {
        ok: true,
        tool: "evaluate_settlement_policy",
        summary: `would credit ${usd(credit)} · ${settles ? "settles" : "leaves " + usd(remaining) + " outstanding"}`,
        data: {
          decidable: true,
          paymentValueCents: payment.value_cents,
          outstandingCents: outstanding,
          wouldCreditCents: credit,
          remainingAfterCents: remaining,
          excessCents: (payment.value_cents ?? 0) - credit,
          toleranceCents: tolerance,
          settlesWithinTolerance: settles && remaining > 0,
          policyId: ctx.policy.policyId,
        },
        evidenceRefs: [...evidenceRefsForPayment(payment), `invoice:${invoice.id}`],
      };
    },
  },
  {
    name: "propose_reconciliation",
    description: "Compute a proposed reconciliation for human review. Nothing is persisted here and no accounting state is written: the proposal is returned to you, and the runner records it only after your final structured finding passes validation and the deterministic policy gate.",
    spendsApiCredits: false,
    inputSchema: {
      type: "object",
      properties: {
        paymentId: { type: "string", minLength: 3, maxLength: 300 },
        invoiceId: { type: "string", minLength: 3, maxLength: 200 },
        rationale: { type: "string", minLength: 10, maxLength: 600 },
      },
      required: ["paymentId", "rationale"],
      additionalProperties: false,
    },
    async execute(ctx, args): Promise<ToolResult> {
      const payment = await getPayment(ctx.db, String(args.paymentId));
      if (!payment) return { ok: false, tool: "propose_reconciliation", summary: "payment not found", data: null, evidenceRefs: [], error: "not_found" };
      const invoiceId = args.invoiceId ? String(args.invoiceId) : null;
      const invoice = invoiceId ? await getInvoice(ctx.db, invoiceId) : null;
      const valueCents = payment.value_cents ?? 0;
      const outstanding = invoice ? Math.max(invoice.amount_due_cents - invoice.paid_cents, 0) : 0;
      const credit = invoice ? Math.min(valueCents, outstanding) : 0;
      const remaining = invoice ? invoice.amount_due_cents - invoice.paid_cents - credit : 0;
      const proposal: Proposal = {
        kind: invoice ? "allocate" : "escalate",
        paymentId: payment.id,
        invoiceId: invoice?.id ?? null,
        amountCents: String(credit),
        toleranceAppliedCents: String(invoice && remaining > 0 && remaining <= invoice.settlement_tolerance_cents ? remaining : 0),
        rationale: String(args.rationale),
        policyId: ctx.policy.policyId,
        evidenceRefs: evidenceRefsForPayment(payment),
        requiresHumanApproval: true,
      };
      return {
        ok: true,
        tool: "propose_reconciliation",
        // Not "recorded": nothing is written here. The runner persists the proposal only after the
        // finding is validated and the policy gate passes. Saying "recorded" made a stalled run look
        // like a failed database commit when it was an interrupted model turn.
        summary: `draft proposal computed, not yet recorded: ${proposal.kind} ${usd(credit)}`,
        data: { proposal },
        evidenceRefs: proposal.evidenceRefs,
        proposal,
      };
    },
  },
  {
    name: "request_human_review",
    description: "Escalate a payment to a human with a specific question. Returns a recorded escalation; takes no accounting action.",
    spendsApiCredits: false,
    inputSchema: {
      type: "object",
      properties: {
        paymentId: { type: "string", minLength: 3, maxLength: 300 },
        question: { type: "string", minLength: 10, maxLength: 400 },
      },
      required: ["paymentId", "question"],
      additionalProperties: false,
    },
    async execute(ctx, args): Promise<ToolResult> {
      const payment = await getPayment(ctx.db, String(args.paymentId));
      if (!payment) return { ok: false, tool: "request_human_review", summary: "payment not found", data: null, evidenceRefs: [], error: "not_found" };
      return {
        ok: true,
        tool: "request_human_review",
        summary: "escalation recorded for human review",
        data: {
          paymentId: payment.id,
          signature: payment.signature,
          question: String(args.question),
          valueUsd: usd(payment.value_cents),
          evidenceRefs: evidenceRefsForPayment(payment),
        },
        evidenceRefs: evidenceRefsForPayment(payment),
        proposal: {
          kind: "escalate",
          paymentId: payment.id,
          invoiceId: null,
          amountCents: "0",
          toleranceAppliedCents: "0",
          rationale: String(args.question),
          policyId: ctx.policy.policyId,
          evidenceRefs: evidenceRefsForPayment(payment),
          requiresHumanApproval: true,
        },
      };
    },
  },
];

export const TOOL_NAMES = TOOLS.map((tool) => tool.name);

export function getTool(name: string): ToolDefinition | null {
  return TOOLS.find((tool) => tool.name === name) ?? null;
}

export interface InvocationRecord {
  readonly tool: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly resultDigest: string;
}

export interface InvokeOutcome {
  readonly result: ToolResult;
  readonly record: InvocationRecord;
  readonly proposal: Proposal | null;
}

/**
 * The single entry point the agent may use. Validates, budgets, executes and
 * audits. A failed validation is still audited, because attempted misuse is
 * exactly the thing a reviewer needs to see.
 */
export async function invokeTool(
  ctx: ToolContext,
  name: string,
  args: unknown,
): Promise<InvokeOutcome> {
  const started = Date.now();
  const tool = getTool(name);
  const at = ctx.nowIso();

  const finish = async (result: ToolResult): Promise<InvokeOutcome> => {
    const durationMs = Date.now() - started;
    const digest = await sha256Hex(JSON.stringify({ ok: result.ok, summary: result.summary, data: result.data ?? null }));
    await ctx.audit({
      id: `tool:${at}:${name}:${digest.slice(0, 12)}`,
      at,
      tool: name,
      inputJson: JSON.stringify(args ?? null).slice(0, 4000),
      ok: result.ok,
      error: result.error ?? null,
      resultDigest: digest,
      evidenceRefsJson: JSON.stringify(result.evidenceRefs),
      proposalJson: result.proposal ? JSON.stringify(result.proposal) : null,
      durationMs,
      runId: ctx.runId,
    });
    return { result, record: { tool: name, ok: result.ok, durationMs, resultDigest: digest }, proposal: result.proposal ?? null };
  };

  if (!tool) {
    return finish({ ok: false, tool: name, summary: "unknown tool", data: null, evidenceRefs: [], error: "unknown_tool" });
  }

  try {
    const validated = validateArgs(tool.inputSchema, args ?? {});
    const result = await tool.execute(ctx, validated);
    return finish(result);
  } catch (error) {
    return finish({
      ok: false,
      tool: name,
      summary: "invalid arguments",
      data: null,
      evidenceRefs: [],
      error: error instanceof Error ? error.message.slice(0, 300) : "invalid",
    });
  }
}

export function toolManifest(): Array<{ name: string; description: string; inputSchema: unknown; spendsApiCredits: boolean }> {
  return TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    spendsApiCredits: tool.spendsApiCredits,
  }));
}
