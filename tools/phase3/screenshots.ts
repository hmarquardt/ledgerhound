/**
 * Browser capture for Phase 3.
 *
 * It drives real Chrome against the running Worker: signs in for the workspace pages, captures
 * each principal view at desktop, tablet and mobile widths, and fails loudly on a console error,
 * a horizontal overflow or a missing first heading — the three things that make a page look fine
 * in source and broken in a browser.
 *
 *   LEDGERHOUND_BASE_URL=http://127.0.0.1:8789 LEDGERHOUND_ADMIN_TOKEN=... \
 *     node tools/phase3/screenshots.ts [--out evidence/phase3/screenshots] [--no-auth]
 */

import puppeteer from "puppeteer-core";
import type { Browser, Page } from "puppeteer-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.LEDGERHOUND_BASE_URL ?? "http://127.0.0.1:8789";
const TOKEN = process.env.LEDGERHOUND_ADMIN_TOKEN ?? "";
const outIndex = process.argv.indexOf("--out");
const OUT = outIndex >= 0 ? (process.argv[outIndex + 1] ?? "evidence/phase3/screenshots") : "evidence/phase3/screenshots";
const NO_AUTH = process.argv.includes("--no-auth");

interface View {
  readonly name: string;
  readonly path: string;
  readonly auth: boolean;
  readonly widths?: readonly number[];
}

const VIEWS: readonly View[] = [
  { name: "01-landing", path: "/", auth: false, widths: [1280, 834, 390] },
  { name: "02-demo", path: "/demo", auth: false, widths: [1280, 390] },
  { name: "03-demo-investigation", path: "/demo/investigations", auth: false, widths: [1280, 390] },
  { name: "04-app-overview", path: "/app", auth: true, widths: [1280, 390] },
  { name: "05-app-attention", path: "/app/attention", auth: true, widths: [1280] },
  { name: "06-app-invoices", path: "/app/invoices", auth: true, widths: [1280] },
  { name: "07-app-payments", path: "/app/payments", auth: true, widths: [1280] },
  { name: "08-app-investigations", path: "/app/investigations", auth: true, widths: [1280, 390] },
  { name: "09-login", path: "/login", auth: false, widths: [1280] },
];

interface Problem {
  readonly view: string;
  readonly width: number;
  readonly kind: string;
  readonly detail: string;
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts?.ready ?? Promise.resolve());
  await new Promise((resolve) => setTimeout(resolve, 180));
}

async function capture(browser: Browser, view: View, width: number, cookie: string | null): Promise<Problem[]> {
  const page = await browser.newPage();
  const problems: Problem[] = [];
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(String(error)));
  await page.setViewport({ width, height: 1000, deviceScaleFactor: width < 500 ? 3 : 2 });
  if (cookie) await page.setCookie({ name: "lh_admin", value: cookie, domain: new URL(BASE).hostname, path: "/" });

  let url = `${BASE}${view.path}`;
  if (view.path === "/demo/investigations") {
    // Follow the first investigation link so the flagship timeline is what gets captured.
    await page.goto(`${BASE}/demo`, { waitUntil: "networkidle0" });
    const href = await page.evaluate(() => {
      const link = Array.from(document.querySelectorAll('a[href^="/demo/investigations/"]'))[0] as HTMLAnchorElement | undefined;
      return link?.getAttribute("href") ?? null;
    });
    if (!href) {
      problems.push({ view: view.name, width, kind: "missing", detail: "no investigation link on /demo" });
      await page.close();
      return problems;
    }
    url = `${BASE}${href}`;
  }

  const response = await page.goto(url, { waitUntil: "networkidle0" });
  const status = response?.status() ?? 0;
  if (status >= 400) problems.push({ view: view.name, width, kind: "status", detail: `${url} -> HTTP ${status}` });
  await settle(page);

  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    h1: document.querySelector("h1")?.textContent?.trim().slice(0, 80) ?? null,
    title: document.title,
    focusables: document.querySelectorAll("a,button,input,select,textarea").length,
  }));
  if (metrics.scrollWidth > metrics.clientWidth + 2) {
    problems.push({ view: view.name, width, kind: "overflow", detail: `scrollWidth ${metrics.scrollWidth} > client ${metrics.clientWidth}` });
  }
  if (!metrics.h1) problems.push({ view: view.name, width, kind: "heading", detail: "no h1" });
  if (consoleErrors.length > 0) problems.push({ view: view.name, width, kind: "console", detail: consoleErrors.slice(0, 2).join(" | ") });

  const suffix = width >= 1200 ? "desktop" : width >= 700 ? "tablet" : "mobile";
  await page.screenshot({ path: join(OUT, `${view.name}-${suffix}.jpg`), quality: 82, type: "jpeg", fullPage: true });
  await page.close();
  return problems;
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--force-color-profile=srgb"],
  });
  const problems: Problem[] = [];
  for (const view of VIEWS) {
    if (NO_AUTH && view.auth) continue;
    for (const width of view.widths ?? [1280]) {
      problems.push(...(await capture(browser, view, width, TOKEN || null)));
      process.stdout.write(`  ${view.name} @${width}\n`);
    }
  }
  await browser.close();
  writeFileSync(join(OUT, "qa-findings.json"), JSON.stringify({ base: BASE, capturedAt: new Date().toISOString(), problems }, null, 2));
  if (problems.length === 0) {
    console.log("\nNo layout, status, heading or console problems detected.");
  } else {
    console.log(`\n${problems.length} problem(s):`);
    for (const problem of problems) console.log(`  ${problem.view} @${problem.width}: ${problem.kind} — ${problem.detail}`);
    process.exitCode = 1;
  }
}

await main();
