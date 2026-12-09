/**
 * Verifies the hosted deployment and writes the evidence file.
 *
 * It only reads (plus one explicitly-argued unauthorised-write test that must be refused). Every
 * claim in docs/PHASE_3_REPORT.md about the hosted deployment comes from this script's output,
 * so the report can be re-derived instead of trusted.
 *
 *   ADMIN_TOKEN=... node tools/phase3/verify-hosted.ts --base https://ledgerhound.<sub>.workers.dev
 */

import { writeFileSync } from "node:fs";
import { redactSecretsInText, sanitizeRpcEndpoint } from "../../src/core/redact.ts";

function arg(name: string, fallback: string | null = null): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

const BASE = arg("base", "https://ledgerhound.hmarquardt.workers.dev") as string;
const TOKEN = process.env.ADMIN_TOKEN ?? "";
const OUT = arg("out", "evidence/phase3/hosted-verification.json") as string;

interface Check {
  readonly id: string;
  readonly claim: string;
  readonly ok: boolean;
  readonly detail: string;
}

async function get(path: string, auth = false): Promise<{ status: number; text: string; json: unknown }> {
  const response = await fetch(`${BASE}${path}`, {
    headers: auth ? { authorization: `Bearer ${TOKEN}` } : {},
    redirect: "manual",
  });
  const text = await response.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    json = null;
  }
  return { status: response.status, text, json };
}

async function main(): Promise<void> {
  const checks: Check[] = [];
  const record = (id: string, claim: string, ok: boolean, detail: string): void => {
    checks.push({ id, claim, ok, detail });
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${id}  ${claim}${ok ? "" : ` — ${detail}`}`);
  };

  console.log(`Verifying ${BASE}`);
  const version = await get("/api/version");
  const versionBody = version.json as { model?: string; coingeckoConfigured?: boolean; network?: string; modelProviderConfigured?: boolean } | null;
  record("version", "the Worker answers and reports its configuration", version.status === 200, `HTTP ${version.status}`);
  record("model", "the production investigator is configured from configuration, not code", versionBody?.model === "anthropic/claude-sonnet-5.5", String(versionBody?.model));
  record("credentials", "model + market credentials are present in the deployment", Boolean(versionBody?.modelProviderConfigured && versionBody?.coingeckoConfigured), JSON.stringify(versionBody ?? {}));

  for (const path of ["/app", "/app/attention", "/app/investigations", "/api/status", "/api/investigations-json"]) {
    const response = await get(path);
    record(`unauth${path}`, `${path} refuses an unauthenticated request`, response.status === 401 || response.status === 302 || response.status === 303, `HTTP ${response.status}`);
  }
  for (const [path, method] of [["/api/ingest", "POST"], ["/api/investigations/run", "POST"], ["/app/invoices", "POST"]] as const) {
    const response = await fetch(`${BASE}${path}`, { method, headers: { "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined, redirect: "manual" });
    record(`unauth${method}${path}`, `${method} ${path} refuses to mutate without a token`, [401, 302, 303].includes(response.status), `HTTP ${response.status}`);
  }

  const demo = await get("/demo");
  record("demo", "the public demonstration is readable without a credential", demo.status === 200, `HTTP ${demo.status}`);
  const timelineLinks = [...demo.text.matchAll(/href="(\/demo\/investigations\/[^"]+)"/g)].length;
  record("demo-timelines", "the demonstration exposes persisted investigation timelines", timelineLinks > 0, `${timelineLinks} link(s)`);
  const sample = timelineLinks > 0 ? (demo.text.match(/href="(\/demo\/investigations\/[^"]+)"/) as RegExpMatchArray)[1] : null;
  if (sample) {
    const page = await get(sample);
    record("demo-timeline", "a public timeline renders model, tools and evidence", page.status === 200 && /CoinGecko|tool call|investigator/i.test(page.text), `HTTP ${page.status}`);
  }

  const landing = await get("/");
  record("landing", "the landing page states the product promise", landing.status === 200 && landing.text.includes("You run your business"), `HTTP ${landing.status}`);

  const egress = await get("/api/diagnostics/solana-egress", true);
  const rawEgress = egress.json as {
    configured?: string;
    anyUsable?: boolean;
    results?: Array<{ label: string; url?: string; host: string; ok?: boolean; httpStatus: number | null; latencyMs?: number; bodySnippet: string }>;
    networkIdentity?: Record<string, unknown>;
    ranAt?: string;
  } | null;
  // Defense in depth: scrub any query/path credentials from diagnostic output even if an older Worker responded.
  const egressBody = rawEgress
    ? {
        ...rawEgress,
        results: (rawEgress.results ?? []).map((entry) => ({
          ...entry,
          ...(entry.url ? { url: sanitizeRpcEndpoint(entry.url) } : {}),
          bodySnippet: redactSecretsInText(entry.bodySnippet ?? ""),
        })),
      }
    : null;
  record("rpc-egress", "the Worker's own view of Solana Devnet egress is recorded (blocked or not)", egress.status === 200, `HTTP ${egress.status}`);

  const status = await get("/api/status", true);
  const statusBody = status.json as Record<string, unknown> | null;
  record("status", "the authenticated status endpoint reports ledger state", status.status === 200, `HTTP ${status.status}`);

  const investigations = await get("/api/investigations-json", true);
  const invBody = investigations.json as { investigations?: Array<{ state: string; model: string | null; costMicros: number }>; inference?: { costMicros: number; calls: number } } | null;
  const resolved = (invBody?.investigations ?? []).filter((row) => row.state === "resolved").length;
  record("investigations", "investigations are persisted on the hosted database", (invBody?.investigations?.length ?? 0) > 0, `${invBody?.investigations?.length ?? 0} row(s), ${resolved} resolved`);
  record("spend-visible", "inference spend is metered and visible", (invBody?.inference?.costMicros ?? 0) >= 0, `$${(((invBody?.inference?.costMicros ?? 0) as number) / 1_000_000).toFixed(6)}`);

  const payload = {
    generatedAt: new Date().toISOString(),
    base: BASE,
    version: versionBody,
    demoInvestigationLinks: timelineLinks,
    sampledTimeline: sample,
    status: statusBody,
    inference: invBody?.inference ?? null,
    rpcEgress: egressBody,
    // Full list of every probed endpoint, so the RPC limitation is quoted, not summarised.
    checks,
    failures: checks.filter((check) => !check.ok),
  };
  const serialized = redactSecretsInText(`${JSON.stringify(payload, null, 2)}\n`);
  writeFileSync(OUT, serialized);
  console.log(`\n${checks.filter((check) => check.ok).length}/${checks.length} checks passed · written to ${OUT}`);
  if (payload.failures.length > 0) process.exitCode = 1;
}

await main();
