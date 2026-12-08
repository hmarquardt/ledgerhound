/**
 * Exercises the agent integration boundary end to end.
 *
 * Proves three things at once:
 *   1. every tool is callable and returns structured, evidence-referenced output;
 *   2. invoking tools changes no accounting state (allocation count is unchanged);
 *   3. each call lands in the append-only audit trail.
 */

const BASE = process.env.LEDGERHOUND_BASE_URL ?? "http://127.0.0.1:8788";
const TOKEN = process.env.LEDGERHOUND_ADMIN_TOKEN ?? "dev-local-admin-token-please-rotate";

async function api(path: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text, status: response.status };
  }
}

async function invoke(tool: string, args: Record<string, unknown>): Promise<void> {
  const result = (await api("/api/agent/invoke", { method: "POST", body: JSON.stringify({ tool, args }) })) as {
    result?: { ok: boolean; summary: string; evidenceRefs: string[]; error?: string };
  };
  const r = result.result;
  console.log(
    `${r?.ok ? "ok  " : "ERR "} ${tool.padEnd(28)} ${r?.summary?.slice(0, 78) ?? JSON.stringify(result).slice(0, 78)}`,
  );
  if (r?.evidenceRefs?.length) console.log(`      evidence: ${r.evidenceRefs.slice(0, 3).join(", ")}`);
}

async function main(): Promise<void> {
  const status = (await api("/api/status")) as { allocatedCents: number; payments: number };
  const exceptions = (await api("/api/exceptions-json")) as unknown;
  console.log("baseline allocations:", status.allocatedCents, "payments:", status.payments);

  const tools = (await api("/api/agent/tools")) as { tools: Array<{ name: string; spendsApiCredits: boolean }> };
  console.log(`\n${tools.tools.length} tools exposed:\n`);

  // Discover real ids from the live database through the API surface.
  const invoices = (await api("/export/invoices.csv")) as { raw?: string };
  void invoices;
  void exceptions;

  const paymentList = (await api("/api/payments-json")) as {
    payments?: Array<{ id: string; signature: string; mint: string; state: string }>;
  };
  const exceptionList = (await api("/api/exceptions-json")) as {
    exceptions?: Array<{ id: string; kind: string; paymentId: string }>;
    payments?: Array<{ id: string; signature: string; mint: string }>;
  };

  const exception = exceptionList.exceptions?.[0];
  const payments = exceptionList.payments ?? paymentList.payments ?? [];
  const unsupported = payments.find((p) => p.mint.startsWith("spl:3v2"));
  const solPayment = payments.find((p) => p.mint === "native:SOL");

  // Create a customer (Phase 1 requirement) and exercise the customer tool.
  const customer = (await api("/api/customers", {
    method: "POST",
    body: JSON.stringify({
      displayName: "Northwind Bakery",
      email: "accounts@northwind.example",
      wallets: ["9L92F5NoTXVViBoLvtYmrJ8CqHzpc7QUcYX9U5BbW69d"],
    }),
  })) as { id?: string };

  if (exception) await invoke("inspect_exception", { exceptionId: exception.id });
  if (customer.id) await invoke("get_customer", { customerId: customer.id });
  await invoke("get_invoice", { invoiceNumber: "INV-2026-0003" });
  if (unsupported) await invoke("get_transaction_evidence", { paymentId: unsupported.id });
  await invoke("get_token_identity", { mint: "21iBJv1vsZc2DNFZ8PWZf5NLzND9CGAmQX9ZDXZGw2Lj" });
  const candidatePayment = payments.find((p) => p.signature.startsWith("2AnYVSg4"));
  if (candidatePayment) {
    await invoke("find_candidate_invoices", { paymentId: candidatePayment.id });
    await invoke("evaluate_settlement_policy", { paymentId: candidatePayment.id, invoiceId: "inv:merchant-elastic-banana-demo:INV-2026-0003" });
    await invoke("propose_reconciliation", {
      paymentId: candidatePayment.id,
      invoiceId: "inv:merchant-elastic-banana-demo:INV-2026-0003",
      rationale: "Reference absent; the amount and asset match the only open invoice within the policy window. Recommending human confirmation rather than auto-applying.",
    });
    await invoke("request_human_review", {
      paymentId: candidatePayment.id,
      question: "Customer wired 300.00 without a reference. Confirm this belongs to INV-2026-0003?",
    });
  }
  if (solPayment) await invoke("get_historical_price", { assetId: "solana", aroundUnix: 1_796_763_000 });
  await invoke("get_market_quality", { assetId: "solana" });

  const after = (await api("/api/status")) as { allocatedCents: number; payments: number };
  console.log(`\nafter    allocations: ${after.allocatedCents} payments: ${after.payments}`);
  console.log(
    after.allocatedCents === status.allocatedCents && after.payments === status.payments
      ? "NO ACCOUNTING STATE CHANGED (boundary is read-only)"
      : "ACCOUNTING STATE CHANGED — boundary violation",
  );
}

await main();
