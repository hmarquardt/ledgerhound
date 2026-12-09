/**
 * Unauthenticated headless-Chrome acceptance verifier for both public demonstrations
 * (Devnet + Mainnet).
 *
 * Verifies:
 *   - navigation across all public `/demo*` routes (desktop 1280px & mobile 390px)
 *   - zero horizontal overflow and zero console/page errors
 *   - independent Solana Explorer links matching deployment network
 *   - disabled actionable payment requests (/pay/:ref + 410 on /qr.svg + no solana: URIs)
 *   - zero credential or raw operator-identity leakage
 *   - strict mutation refusal (401/405) on all write/admin endpoints
 *
 * Usage:
 *   node tools/phase4-mainnet/verify-public-demo.ts \
 *     --base https://ledgerhound-mainnet.hmarquardt.workers.dev \
 *     --network mainnet-beta \
 *     --out evidence/phase4-mainnet/public-demo-qa-mainnet.json
 */

import puppeteer from "puppeteer-core";
import { writeFileSync } from "node:fs";

function arg(name: string, fallback: string | null = null): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

const BASE = (arg("base", "https://ledgerhound-mainnet.hmarquardt.workers.dev") as string).replace(/\/$/, "");
const NETWORK = arg("network", "mainnet-beta") as "devnet" | "mainnet-beta";
const OUT = arg("out");

interface CheckResult {
  readonly id: string;
  readonly ok: boolean;
  readonly detail: string;
}

const checks: CheckResult[] = [];
function record(id: string, ok: boolean, detail: string): void {
  checks.push({ id, ok, detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${id}  ${detail}`);
}

const LEAK_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ["api-key-param", /(api[-_]?key|apikey)=[A-Za-z0-9._-]{12,}/i],
  ["coingecko-key", /CG-[A-Za-z0-9]{10,}/],
  ["openrouter-key", new RegExp(["sk", "or", "v1", "[A-Za-z0-9]{10,}"].join("-"))],
  ["operator-identity", /operator:[A-Za-z0-9_.-]+/],
];

async function main(): Promise<void> {
  console.log(`Unauthenticated public-demo QA: ${BASE} (${NETWORK})`);

  const versionRes = await fetch(`${BASE}/version.json`);
  const version = (await versionRes.json()) as Record<string, unknown>;
  record("version", versionRes.status === 200 && version.network === NETWORK, JSON.stringify({
    status: versionRes.status,
    commit: version.commit,
    network: version.network,
    ingestEnabled: version.ingestEnabled,
    investigationsEnabled: version.investigationsEnabled,
    paymentRequestsDisabled: version.paymentRequestsDisabled,
    demoStatus: version.demoStatus,
  }));

  const browser = await puppeteer.launch({
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--force-color-profile=srgb"],
  });

  const discovered: { invoice?: string; payment?: string; investigation?: string; reference?: string } = {};

  async function inspectRoute(label: string, path: string, width: number): Promise<string> {
    const page = await browser.newPage();
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => consoleErrors.push(String(err)));
    await page.setViewport({ width, height: 900, deviceScaleFactor: 2 });

    const response = await page.goto(`${BASE}${path}`, { waitUntil: "networkidle0" });
    const status = response?.status() ?? 0;
    const html = await page.content();
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      h1: document.querySelector("h1")?.textContent?.trim() ?? "",
      explorerLinks: Array.from(document.querySelectorAll('a[href*="explorer.solana.com/tx/"]')).map((el) =>
        (el as HTMLAnchorElement).href,
      ),
      invoiceLink: (document.querySelector('a[href^="/demo/invoices/"]') as HTMLAnchorElement | null)?.getAttribute("href") ?? null,
      paymentLink: (document.querySelector('a[href^="/demo/payments/"]') as HTMLAnchorElement | null)?.getAttribute("href") ?? null,
      investigationLink:
        (document.querySelector('a[href^="/demo/investigations/"]') as HTMLAnchorElement | null)?.getAttribute("href") ?? null,
      hasDecisionForm: Boolean(document.querySelector('form[action*="/decision"], button[name="decision"]')),
      hasRunForm: Boolean(document.querySelector('form[action="/api/investigations/run"], form[action="/api/ingest"]')),
    }));

    if (metrics.invoiceLink && !discovered.invoice) discovered.invoice = metrics.invoiceLink;
    if (metrics.paymentLink && !discovered.payment) discovered.payment = metrics.paymentLink;
    if (metrics.investigationLink && !discovered.investigation) discovered.investigation = metrics.investigationLink;

    const leaks = LEAK_PATTERNS.filter(([, re]) => re.test(html)).map(([name]) => name);
    const overflow = metrics.scrollWidth > metrics.clientWidth + 2;

    record(
      `${label}@${width}`,
      status === 200 && !overflow && consoleErrors.length === 0 && metrics.h1.length > 0 && leaks.length === 0 && !metrics.hasDecisionForm && !metrics.hasRunForm,
      `HTTP ${status} · h1="${metrics.h1.slice(0, 48)}" · overflow=${overflow ? `${metrics.scrollWidth}>${metrics.clientWidth}` : "0"} · consoleErrors=${consoleErrors.length} · leaks=${leaks.join(",") || "none"}`,
    );

    if (metrics.explorerLinks.length > 0) {
      const clusterOk =
        NETWORK === "devnet"
          ? metrics.explorerLinks.every((u) => u.includes("cluster=devnet"))
          : metrics.explorerLinks.every((u) => !u.includes("cluster=devnet"));
      record(`${label}-explorer@${width}`, clusterOk, `${metrics.explorerLinks.length} Solana Explorer link(s) match ${NETWORK}`);
    }

    await page.close();
    return html;
  }

  // Primary routes at both desktop and mobile
  const landingHtml = await inspectRoute("landing", "/", 1280);
  await inspectRoute("landing", "/", 390);
  const expectedOtherDemo =
    NETWORK === "mainnet-beta"
      ? "https://ledgerhound.elasticbanana.com/demo"
      : "https://ledgerhound-mainnet.hmarquardt.workers.dev/demo";
  record(
    "homepage-links-both-demos",
    landingHtml.includes('href="/demo"') && landingHtml.includes(`href="${expectedOtherDemo}"`),
    `homepage links to both /demo and ${expectedOtherDemo}`,
  );

  const demoHtml = await inspectRoute("demo", "/demo", 1280);
  await inspectRoute("demo", "/demo", 390);
  if (NETWORK === "mainnet-beta") {
    record(
      "mainnet-recovered-notice",
      version.demoStatus === "completed_funds_recovered" && demoHtml.includes("demonstration funds have been recovered"),
      `demoStatus=${String(version.demoStatus)} and recovered notice visible`,
    );
  }

  for (const [label, path] of [
    ["demo-invoices", "/demo/invoices"],
    ["demo-payments", "/demo/payments"],
    ["demo-exceptions", "/demo/exceptions"],
    ["demo-investigations", "/demo/investigations"],
    ["demo-journal", "/demo/journal"],
  ] as const) {
    await inspectRoute(label, path, 1280);
    await inspectRoute(label, path, 390);
  }

  // Follow real discovered detail links
  if (discovered.invoice) {
    const html = await inspectRoute("demo-invoice-detail", discovered.invoice, 1280);
    await inspectRoute("demo-invoice-detail", discovered.invoice, 390);
    record("invoice-no-solana-uri", !html.includes("solana:") && !html.includes("/qr.svg") && html.includes("Payment request disabled"), "retired wallet QR/URI absent");
    const refMatch = /<dt>Historical reference<\/dt><dd class="mono">([1-9A-HJ-NP-Za-km-z]{32,44})<\/dd>/.exec(html);
    if (refMatch) discovered.reference = refMatch[1];
  } else {
    record("demo-invoice-detail", false, "no invoice link discovered");
  }

  if (discovered.payment) {
    const html = await inspectRoute("demo-payment-detail", discovered.payment, 1280);
    await inspectRoute("demo-payment-detail", discovered.payment, 390);
    record("payment-valuation-and-explorer", html.includes("Valuation evidence") && html.includes("explorer.solana.com/tx/"), "valuation evidence & Explorer link present");
  } else {
    record("demo-payment-detail", false, "no payment link discovered");
  }

  if (discovered.investigation) {
    const html = await inspectRoute("demo-investigation-detail", discovered.investigation, 1280);
    await inspectRoute("demo-investigation-detail", discovered.investigation, 390);
    record(
      "investigation-evidence",
      html.includes("The timeline") && html.includes("Policy gate result") && !html.includes('name="decision"'),
      "timeline + policy gate visible, approval controls absent",
    );
  } else {
    record("demo-investigation-detail", false, "no investigation link discovered");
  }

  // Retired /pay/:reference and /pay/:reference/qr.svg
  if (discovered.reference) {
    const payHtml = await inspectRoute("retired-pay-page", `/pay/${discovered.reference}`, 390);
    record("retired-pay-no-uri", payHtml.includes("Payment requests disabled") && !payHtml.includes("solana:") && !payHtml.includes("/qr.svg"), `/pay/${discovered.reference} disabled cleanly`);
    const qrRes = await fetch(`${BASE}/pay/${discovered.reference}/qr.svg`, { redirect: "manual" });
    record("retired-qr-410", qrRes.status === 410, `GET /pay/${discovered.reference}/qr.svg -> HTTP ${qrRes.status}`);
  } else {
    record("retired-pay-page", false, "no invoice reference discovered");
  }

  await browser.close();

  // Mutation & admin denial checks
  const mutationTests: ReadonlyArray<[string, string, number[]]> = [
    ["GET", "/app", [401]],
    ["GET", "/api/status", [401]],
    ["POST", "/demo", [405]],
    ["POST", "/demo/invoices", [405]],
    ["POST", "/demo/journal", [405]],
    ["POST", "/api/ingest", [401]],
    ["POST", "/api/investigations/run", [401]],
    ["POST", "/api/agent/invoke", [401]],
    ["POST", "/app/invoices", [401]],
  ];
  for (const [method, path, allowed] of mutationTests) {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: method === "POST" ? "{}" : undefined,
      redirect: "manual",
    });
    record(`deny-${method}-${path}`, allowed.includes(res.status), `${method} ${path} -> HTTP ${res.status}`);
  }

  const failures = checks.filter((c) => !c.ok);
  console.log(`\n${checks.length - failures.length}/${checks.length} checks passed`);
  if (OUT) {
    writeFileSync(OUT, `${JSON.stringify({ generatedAt: new Date().toISOString(), base: BASE, network: NETWORK, version, discovered, total: checks.length, failures, checks }, null, 2)}\n`);
  }
  if (failures.length > 0) process.exitCode = 1;
}

await main();
