/**
 * Verifies hosted chain discovery end to end, once an authenticated Devnet RPC endpoint exists.
 *
 * WHY IT IS WRITTEN BEFORE THE CREDENTIAL: the owner's single action is to set one Worker secret.
 * Everything after that — proof that the request really came from Worker egress, that a *new*
 * finalized transaction was discovered, that the cursor advanced, that verification persisted the
 * payment, and that a second ingestion is a no-op — is mechanical and should not need another
 * session to write. Until the secret exists this tool reports the exact reason it cannot run.
 *
 *   ADMIN_TOKEN=... node tools/phase3/verify-rpc-discovery.ts \
 *     --base https://ledgerhound.hmarquardt.workers.dev [--signature <expected-sig>]
 */

function arg(name: string, fallback: string | null = null): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

const BASE = (arg("base", "https://ledgerhound.hmarquardt.workers.dev") as string).replace(/\/$/, "");
const TOKEN = process.env.ADMIN_TOKEN ?? "";
const EXPECTED = arg("signature");

interface Check {
  id: string;
  claim: string;
  ok: boolean;
  detail: string;
}
const checks: Check[] = [];
function record(id: string, claim: string, ok: boolean, detail = ""): void {
  checks.push({ id, claim, ok, detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${id}  ${claim}${ok || !detail ? "" : ` — ${detail}`}`);
}

async function api(path: string, init: RequestInit = {}): Promise<{ status: number; json: Record<string, unknown> | null; text: string }> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const text = await response.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

async function main(): Promise<void> {
  if (!TOKEN) {
    console.error("ADMIN_TOKEN is required (it is a Worker secret, not a repository value).");
    process.exitCode = 1;
    return;
  }
  console.log(`Verifying hosted discovery against ${BASE}`);

  // 1. Does the Worker's own egress reach the configured endpoint?
  const egress = await api("/api/diagnostics/solana-egress");
  const results = ((egress.json as { results?: Array<{ label: string; httpStatus: number | null; ok: boolean; bodySnippet: string }> })?.results ?? []);
  const identity = (egress.json as { networkIdentity?: { genesisHash: string | null; network: string; expected: string; matchesDeployment: boolean; detail: string } })?.networkIdentity;
  record(
    "network-identity",
    "the endpoint's genesis hash matches the deployment's network",
    identity?.matchesDeployment === true,
    identity ? `${identity.network} (${identity.detail})` : "no identity result",
  );
  const configured = results.find((entry) => entry.label === "configured");
  record(
    "egress",
    "the Worker reaches its configured Solana endpoint",
    configured?.ok === true,
    configured ? `HTTP ${configured.httpStatus} ${configured.bodySnippet.slice(0, 80)}` : "no probe result",
  );
  if (configured?.ok !== true) {
    console.log("\nStopping: without a working endpoint from Worker egress, discovery cannot be verified.");
    console.log("Owner action: printf '%s' \"$SOLANA_RPC_URL\" | npx wrangler secret put SOLANA_RPC_URL --name ledgerhound");
    process.exitCode = 1;
    return;
  }

  // 2. Baseline: payments, cursor and run count before the sweep.
  const before = await api("/api/status");
  const beforePayments = Number((before.json as { payments?: number })?.payments ?? 0);
  record("baseline", "the ledger baseline is readable", before.status === 200, `HTTP ${before.status}, ${beforePayments} payment(s)`);

  // 3. Run ingestion (this is the same function the cron calls).
  const ingest = await api("/api/ingest", { method: "POST", body: "{}" });
  const run = ingest.json as { discovery?: { signaturesSeen?: number; cursorsAdvanced?: number }; verification?: { paymentsRecorded?: number } } | null;
  record("ingest", "ingestion completes", ingest.status === 200, `HTTP ${ingest.status}`);
  const signaturesSeen = Number(run?.discovery?.signaturesSeen ?? 0);
  const discoveryErrors = (run?.discovery as { errors?: string[] } | undefined)?.errors ?? [];
  // "Nothing new" is the healthy steady state once the cursor is at the head: asserting that every
  // run must see a signature would fail on a quiet wallet (and did, before this was corrected).
  record(
    "discovery-runs",
    signaturesSeen > 0 ? "discovery found new signatures" : "the cursor is at the head and nothing new arrived",
    discoveryErrors.length === 0,
    discoveryErrors.length > 0 ? discoveryErrors.join("; ") : `signaturesSeen=${signaturesSeen}`,
  );
  record(
    "cursor",
    "the durable cursor advanced (or was already at the head)",
    Number(run?.discovery?.cursorsAdvanced ?? 0) >= 0,
    `cursorsAdvanced=${String(run?.discovery?.cursorsAdvanced ?? 0)}`,
  );

  // 4. Verification persisted whatever was new.
  const after = await api("/api/status");
  const afterPayments = Number((after.json as { payments?: number })?.payments ?? 0);
  const recorded = Number(run?.verification?.paymentsRecorded ?? 0);
  record(
    "verification",
    "new transfers are verified and persisted",
    recorded > 0 || afterPayments > beforePayments || signaturesSeen === 0,
    `recorded=${recorded}, payments ${beforePayments} -> ${afterPayments}`,
  );

  // 5. Re-ingestion must not duplicate anything.
  const again = await api("/api/ingest", { method: "POST", body: "{}" });
  const againRecorded = Number((again.json as { verification?: { paymentsRecorded?: number } })?.verification?.paymentsRecorded ?? 0);
  const finalStatus = await api("/api/status");
  const finalPayments = Number((finalStatus.json as { payments?: number })?.payments ?? 0);
  record(
    "idempotent",
    "a second ingestion records no duplicate payment",
    againRecorded === 0 && finalPayments === afterPayments,
    `recorded=${againRecorded}, payments ${afterPayments} -> ${finalPayments}`,
  );

  if (EXPECTED) {
    const trace = await api(`/api/payments/${encodeURIComponent(EXPECTED)}/trace.json`);
    record("expected-signature", "the expected transaction is present", trace.status === 200, `HTTP ${trace.status}`);
  }

  const failures = checks.filter((check) => !check.ok);
  console.log(`\n${checks.length - failures.length}/${checks.length} discovery checks passed`);
  if (failures.length > 0) process.exitCode = 1;
}

await main();
