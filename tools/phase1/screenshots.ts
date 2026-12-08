/**
 * Captures the Phase 1 interface with the locally installed Chrome.
 * Development tooling only: it drives a real browser against the local preview,
 * signs in with the local admin token, and writes PNGs for the checkpoint report.
 */

import puppeteer from "puppeteer-core";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const BASE = process.env.LEDGERHOUND_BASE_URL ?? "http://127.0.0.1:8788";
const TOKEN = process.env.LEDGERHOUND_ADMIN_TOKEN ?? "dev-local-admin-token-please-rotate";
const OUT = "evidence/phase1/screenshots";

function localDb(): string {
  const dir = ".wrangler/state/v3/d1/miniflare-D1DatabaseObject";
  const files = readdirSync(dir).filter((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite");
  return join(dir, files[0] as string);
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const db = new DatabaseSync(localDb(), { readOnly: true });
  const invoice = db.prepare(`SELECT reference FROM invoices WHERE invoice_number = 'INV-2026-0003'`).get() as
    | { reference: string }
    | undefined;
  const payment = db
    .prepare(`SELECT id FROM payments WHERE signature LIKE '3xMEaxt8%'`)
    .get() as { id: string } | undefined;

  const browser = await puppeteer.launch({
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--force-color-profile=srgb"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 2 });

  // Public payment page (no authentication at all).
  if (invoice) {
    await page.goto(`${BASE}/pay/${invoice.reference}`, { waitUntil: "networkidle0" });
    await page.screenshot({ path: join(OUT, "01-public-payment-page.png"), fullPage: true });
    console.log("captured public payment page");
  }

  // Sign in through the real form.
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle0" });
  await page.screenshot({ path: join(OUT, "02-login.png") });
  await page.type("#token", TOKEN);
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), page.click("button[type=submit]")]);

  const shots: Array<[string, string]> = [
    ["/", "03-overview"],
    ["/invoices", "04-invoices"],
    ["/payments", "05-payments"],
    ["/exceptions", "06-exceptions"],
    ["/agent", "07-agent-boundary"],
    ["/journal", "08-journal"],
    ["/invoices/inv:merchant-elastic-banana-demo:INV-2026-0003", "09-invoice-detail"],
  ];
  for (const [path, name] of shots) {
    await page.goto(`${BASE}${path}`, { waitUntil: "networkidle0" });
    // Long append-only pages are captured at viewport height to keep the artefacts small.
    const fullPage = !name.includes("journal");
    await page.screenshot({ path: join(OUT, `${name}.png`), fullPage });
    console.log(`captured ${name}`);
  }

  if (payment) {
    await page.goto(`${BASE}/payments/${encodeURIComponent(payment.id)}`, { waitUntil: "networkidle0" });
    await page.screenshot({ path: join(OUT, "10-payment-evidence.png"), fullPage: true });
    console.log("captured payment evidence");
  }

  await browser.close();
}

await main();
