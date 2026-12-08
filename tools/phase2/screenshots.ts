/**
 * Captures the Phase 2 investigation interface with the locally installed Chrome.
 *
 * Development tooling only, exactly like the Phase 1 capture script: it drives a real
 * browser against the local preview, signs in with the local admin token, and writes
 * JPEGs for the checkpoint report.
 *
 * The investigation captured here was produced by `tools/phase2/seed-ui-demo.ts`, whose
 * header explains that the *model* in that trace is scripted while everything else is the
 * real implementation. The screenshot therefore shows a scripted-model trace, and the page
 * itself displays `scripted-investigator-v1 via scripted`, so the image cannot be read as
 * evidence of live inference.
 */

import puppeteer from "puppeteer-core";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const BASE = process.env.LEDGERHOUND_BASE_URL ?? "http://127.0.0.1:8788";
const TOKEN = process.env.LEDGERHOUND_ADMIN_TOKEN ?? "dev-local-admin-token-please-rotate";
const OUT = "evidence/phase2/screenshots";

function localDb(): string {
  const dir = ".wrangler/state/v3/d1/miniflare-D1DatabaseObject";
  const files = readdirSync(dir).filter((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite");
  return join(dir, files[0] as string);
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const db = new DatabaseSync(localDb(), { readOnly: true });
  const investigation = db
    .prepare(
      `SELECT i.id, i.state FROM investigations i JOIN proposals p ON p.investigation_id = i.id
        WHERE i.state = 'awaiting_approval' ORDER BY i.updated_at DESC LIMIT 1`,
    )
    .get() as { id: string; state: string } | undefined;
  // Once a case has been decided there is nothing left awaiting approval; capture the
  // most recent decided one so the post-decision state is also on record.
  const decided = db
    .prepare(
      `SELECT i.id, i.state FROM investigations i JOIN proposals p ON p.investigation_id = i.id
        WHERE i.state = 'resolved' ORDER BY i.updated_at DESC LIMIT 1`,
    )
    .get() as { id: string; state: string } | undefined;

  const browser = await puppeteer.launch({
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--force-color-profile=srgb"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 1000, deviceScaleFactor: 2 });

  await page.goto(`${BASE}/login`, { waitUntil: "networkidle0" });
  await page.type("#token", TOKEN);
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), page.click("button[type=submit]")]);

  await page.goto(`${BASE}/investigations`, { waitUntil: "networkidle0" });
  await page.screenshot({ path: join(OUT, "01-investigations-list.jpg"), quality: 82, type: "jpeg", fullPage: true });
  console.log("captured investigation list");

  if (investigation) {
    await page.goto(`${BASE}/investigations/${encodeURIComponent(investigation.id)}`, { waitUntil: "networkidle0" });
    await page.screenshot({ path: join(OUT, "02-investigation-timeline.jpg"), quality: 82, type: "jpeg", fullPage: true });
    console.log(`captured timeline for ${investigation.id}`);
  } else {
    console.log("no awaiting-approval investigation to capture");
  }

  if (decided) {
    await page.goto(`${BASE}/investigations/${encodeURIComponent(decided.id)}`, { waitUntil: "networkidle0" });
    await page.screenshot({ path: join(OUT, "03-investigation-decided.jpg"), quality: 82, type: "jpeg", fullPage: true });
    console.log(`captured decided timeline for ${decided.id}`);
  }

  await browser.close();
}

await main();
