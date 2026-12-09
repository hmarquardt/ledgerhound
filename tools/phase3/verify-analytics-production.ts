/**
 * Verifies CFLab analytics reception on the production origin with a real browser.
 *
 * WHY THIS IS SEPARATE FROM `verify-analytics.ts`: that tool proves the *client* behaves (tag policy,
 * payload shape, DNT/GPC) with the beacon intercepted. This one proves the *platform* receives it:
 * it loads the live production page in Chromium, lets the beacon go, and then reads the row back out
 * of the analytics database. Interception is impossible here on purpose — a suppressed beacon cannot
 * demonstrate reception.
 *
 *   node tools/phase3/verify-analytics-production.ts \
 *     [--base https://ledgerhound.elasticbanana.com] [--site as_...]
 */

import puppeteer from "puppeteer-core";
import { execFileSync } from "node:child_process";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

const BASE = arg("base", "https://ledgerhound.elasticbanana.com").replace(/\/$/, "");
const SITE = arg("site", "as_Rt4EQBAYVaDaFaTnGjxtWk");
const COLLECTOR = "https://analytics.aismallbizguru.com/collect";
const STAMP = Date.now().toString(36);
const UTM = {
  source: `prodcheck-${STAMP}`,
  medium: "acceptance",
  campaign: "phase3.2-release",
  content: "homepage",
  term: "ledgerhound",
};
// A real public page: the 404 path used by the earlier draft correctly carries no collector, so it
// could never demonstrate reception.
const VISIT = "/";
const MARKER = `/__production-analytics-check-${STAMP}`;

interface Check {
  readonly id: string;
  readonly claim: string;
  readonly ok: boolean;
  readonly detail: string;
}
const checks: Check[] = [];
function record(id: string, claim: string, ok: boolean, detail = ""): void {
  checks.push({ id, claim, ok, detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${id}  ${claim}${ok || !detail ? "" : ` — ${detail}`}`);
}

function query(sql: string): Array<Record<string, unknown>> {
  const out = execFileSync(
    "npx",
    ["wrangler", "d1", "execute", "cflab-analytics", "--remote", "--json", "--command", sql],
    { encoding: "utf8", env: { ...process.env, CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "" } },
  );
  const start = out.indexOf("[");
  const parsed = JSON.parse(out.slice(start)) as Array<{ results?: Array<Record<string, unknown>> }>;
  return parsed[0]?.results ?? [];
}

async function main(): Promise<void> {
  console.log(`Production analytics verification against ${BASE}`);
  const browser = await puppeteer.launch({
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });

  // --- 1. A genuine visit, with every UTM parameter -------------------------------------
  // A realistic user agent on purpose: the collector drops declared bots, and HeadlessChrome is one.
  // The point of this tool is a browser visit that a person would actually make; sending a bot UA and
  // then calling the dropped beacon a failure would be testing the bot filter, not the product.
  const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const page = await browser.newPage();
  await page.setUserAgent(UA);
  const beacons: string[] = [];
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("request", (request) => {
    if (request.url() === COLLECTOR) beacons.push(request.postData() ?? "");
  });
  const url = `${BASE}${VISIT}?utm_source=${UTM.source}&utm_medium=${UTM.medium}&utm_campaign=${UTM.campaign}&utm_content=${UTM.content}&utm_term=${UTM.term}`;
  const response = await page.goto(url, { waitUntil: "networkidle0" });
  await new Promise((resolve) => setTimeout(resolve, 1200));

  record("visit", "the production page loads", response?.status() === 404 || response?.status() === 200, `HTTP ${response?.status()}`);
  record("no-console-errors", "the page renders without console errors", consoleErrors.length === 0, consoleErrors.slice(0, 2).join(" | "));
  const html = await page.content();
  record("tag-present", "the collector tag is present on the production page", html.includes("data-lh-analytics") && html.includes(SITE));
  record("beacon-sent", "a real beacon left the browser", beacons.length >= 1, `${beacons.length} beacon(s)`);

  const payload = beacons[0] ? (JSON.parse(beacons[0]) as Record<string, unknown>) : null;
  const sentPath = String(payload?.path ?? "");
  record("beacon-path", "the beacon carries a pathname without a query string", sentPath === VISIT && !sentPath.includes("?"), sentPath);

  // --- 2. Reception: read the row back from the analytics database ----------------------
  // D1 reads can lag a write by a few seconds; poll rather than asserting on the first look.
  let row: Record<string, unknown> | undefined;
  for (let attempt = 0; attempt < 10 && !row; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const rows = query(
      `SELECT event_uid, site_id, domain_id, pathname, utm_source, utm_medium, utm_campaign, utm_content, utm_term FROM analytics_events WHERE site_id = 13 AND utm_source = '${UTM.source}' ORDER BY id DESC LIMIT 1;`,
    );
    row = rows[0];
  }
  record("reception", "the collector persisted the event for this Site", Boolean(row), row ? `event ${String(row.event_uid)}` : "no row");
  if (row) {
    record("reception-domain", "the Origin resolved to the registered primary domain", Number(row.domain_id) === 24, `domain_id ${String(row.domain_id)}`);
    const utmOk =
      row.utm_source === UTM.source &&
      row.utm_medium === UTM.medium &&
      row.utm_campaign === UTM.campaign &&
      row.utm_content === UTM.content &&
      row.utm_term === UTM.term;
    record("reception-utm", "all five UTM parameters were persisted", utmOk, JSON.stringify({
      source: row.utm_source,
      medium: row.utm_medium,
      campaign: row.utm_campaign,
      content: row.utm_content,
      term: row.utm_term,
    }));
  }
  await page.close();

  // --- 3. DNT and GPC suppression, in a real browser -----------------------------------
  for (const [id, prop, value] of [
    ["dnt", "doNotTrack", "1"],
    ["gpc", "globalPrivacyControl", true],
  ] as const) {
    const suppressed = await browser.newPage();
    const blockedBeacons: string[] = [];
    suppressed.on("request", (request) => {
      if (request.url() === COLLECTOR) blockedBeacons.push(request.url());
    });
    await suppressed.setUserAgent(UA);
    await suppressed.evaluateOnNewDocument(
      (name: string, val: unknown) => {
        Object.defineProperty(navigator, name, { get: () => val, configurable: true });
      },
      prop,
      value,
    );
    await suppressed.goto(`${BASE}/?utm_source=${UTM.source}-${id}`, { waitUntil: "networkidle0" });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    record(`suppress-${id}`, `${id.toUpperCase()} suppresses the beacon entirely`, blockedBeacons.length === 0, `${blockedBeacons.length} beacon(s)`);
    await suppressed.close();
  }

  await browser.close();
  const failures = checks.filter((check) => !check.ok);
  console.log(`\n${checks.length - failures.length}/${checks.length} production analytics checks passed`);
  if (failures.length > 0) process.exitCode = 1;
}

await main();
