/**
 * Captures genuine model-led investigations from the running Worker.
 *
 * Unlike `screenshots.ts` (which captures the Phase 2 scripted trace and says so), every
 * investigation behind these images was produced by a real model through the real runner:
 * the pages render `provider: openrouter`, the model id, the tool calls the model chose, the
 * persisted evidence rows and the cost it was billed.
 *
 *   LEDGERHOUND_BASE_URL=http://127.0.0.1:8789 node tools/phase2/screenshots-2-1.ts
 */

import puppeteer from "puppeteer-core";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const BASE = process.env.LEDGERHOUND_BASE_URL ?? "http://127.0.0.1:8788";
const TOKEN = process.env.LEDGERHOUND_ADMIN_TOKEN ?? "dev-local-admin-token-please-rotate";
const OUT = process.env.LEDGERHOUND_SHOT_DIR ?? "evidence/phase2_1/screenshots";
const PERSIST = process.env.LEDGERHOUND_PERSIST_DIR ?? ".wrangler/phase2-1";

function localDb(): string {
  const dir = join(PERSIST, "v3/d1/miniflare-D1DatabaseObject");
  const files = readdirSync(dir).filter((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite");
  return join(dir, files[0] as string);
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const db = new DatabaseSync(localDb(), { readOnly: true });
  const rows = db
    .prepare(`SELECT id, disposition FROM investigations WHERE provider IS NOT NULL ORDER BY updated_at DESC`)
    .all() as Array<{ id: string; disposition: string | null }>;
  const pick = (needle: string): string | null => rows.find((row) => row.id.includes(needle))?.id ?? null;
  const coingecko = pick("5fBQ86ZK");
  const adversarial = pick("2KaF7Utq");
  const ambiguous = pick("5gJmvqye");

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
  await page.screenshot({ path: join(OUT, "01-live-investigations.jpg"), quality: 82, type: "jpeg", fullPage: true });
  console.log("captured the live investigation list");

  const shots: Array<{ id: string | null; file: string; label: string }> = [
    { id: coingecko, file: "02-live-timeline-coingecko-evidence.jpg", label: "CoinGecko market evidence" },
    { id: adversarial, file: "03-live-timeline-adversarial-memo.jpg", label: "adversarial memo" },
    { id: ambiguous, file: "04-live-timeline-ambiguous-match.jpg", label: "ambiguous match" },
  ];
  for (const shot of shots) {
    if (!shot.id) {
      console.log(`no investigation found for ${shot.label}`);
      continue;
    }
    await page.goto(`${BASE}/investigations/${encodeURIComponent(shot.id)}`, { waitUntil: "networkidle0" });
    await page.screenshot({ path: join(OUT, shot.file), quality: 82, type: "jpeg", fullPage: true });
    console.log(`captured ${shot.label} -> ${shot.file}`);
  }

  await browser.close();
}

await main();
