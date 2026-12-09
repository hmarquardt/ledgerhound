/**
 * Phase 4 Mainnet high-resolution browser screenshot and video evidence capture.
 *
 * Drives real Chrome against the live Mainnet demonstration Worker and Solana Explorer,
 * authenticating strictly via an in-memory cookie read from ADMIN_TOKEN (never written to
 * disk, URLs, or logs). Fails loudly on any LedgerHound HTTP >= 400, layout overflow, or
 * console error.
 *
 * Usage:
 *   ADMIN_TOKEN=... node tools/mainnet-demo/capture-video-evidence.ts
 */

import puppeteer from "puppeteer-core";
import type { Browser, Page } from "puppeteer-core";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BASE = (process.env.LEDGERHOUND_BASE_URL ?? "https://ledgerhound-mainnet.hmarquardt.workers.dev").replace(/\/+$/, "");
const TOKEN = process.env.ADMIN_TOKEN ?? process.env.MAINNET_ADMIN_TOKEN ?? process.env.LEDGERHOUND_ADMIN_TOKEN ?? "";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const FFMPEG = "/opt/homebrew/bin/ffmpeg";
const OUT_ROOT = "evidence/phase4-mainnet";
const SHOT_DIR = join(OUT_ROOT, "screenshots");
const VID_DIR = join(OUT_ROOT, "recordings");

const INV_SCENARIO4_ENCODED =
  "inv%3Aexc%3Apay%3Amainnet-beta%3A5ocPWccxCX4WQ7P4fuw2kZbLjiwJiDpGYQqejULjzvXWQaXTfaxKmqpNfQFepUha1cfGu8AnBgHc4m7tF4bfiKju%3A0%3Aunidentified_payment%3A794689b902a7";

const SIGS = {
  s1: "2rUNGfbLNbJWskGLaG9uVA2VNMdWzoP97NWjzKvWCazQoEP4NTaKn7XLjRZpjLxYaEN9ScdmKNtkuFpdNS2qtdH3",
  s2a: "2B6ygmF5cLqwrfVKEH99mdbS6etTZ26WSMyYSp4o8NMyQFNRUWmkqKjWD5QDfPaBFEfZGXPb3gJyK3YXiDziVYCb",
  s2b: "2dvdNyB7KbFmvCG6KFU1n3AttEk165k5DHAJXr1M3JtcVNNzWRBdkzVojTM8n8oJ1BFCD4NAAZXLSU9PzPGJtShB",
  s3: "EKVFas5M6qPPXtSUF3rdJzTHSCf5aPFwncCKakfuShH4rKJqL1B6o5PzmQmMTMc4hkVnKfjxGfityiDiihJxAZM",
  s4: "5ocPWccxCX4WQ7P4fuw2kZbLjiwJiDpGYQqejULjzvXWQaXTfaxKmqpNfQFepUha1cfGu8AnBgHc4m7tF4bfiKju",
} as const;

interface ScreenshotSpec {
  readonly file: string;
  readonly url: string;
  readonly auth: boolean;
  readonly fullPage: boolean;
  readonly label: string;
  readonly scrollToText?: string;
  readonly waitExtraMs?: number;
  readonly isExplorer?: boolean;
}

const SHOTS: readonly ScreenshotSpec[] = [
  {
    file: "01-mainnet-dashboard.png",
    url: `${BASE}/app`,
    auth: true,
    fullPage: true,
    label: "Mainnet merchant dashboard",
  },
  {
    file: "02-invoices-all.png",
    url: `${BASE}/app/invoices`,
    auth: true,
    fullPage: true,
    label: "All four Mainnet invoices settled",
  },
  {
    file: "03-invoice-exact-usdc-INV-M-1001.png",
    url: `${BASE}/app/invoices/inv:merchant-elastic-banana-mainnet:INV-M-1001`,
    auth: true,
    fullPage: true,
    label: "INV-M-1001 exact USDC settlement ($10.00)",
  },
  {
    file: "04-payment-exact-usdc-2rUNGfbL.png",
    url: `${BASE}/app/payments/pay:mainnet-beta:${SIGS.s1}:0`,
    auth: true,
    fullPage: true,
    label: "Verified finalized exact USDC payment (2rUNGfbL)",
  },
  {
    file: "05-invoice-partial-complete-INV-M-1002.png",
    url: `${BASE}/app/invoices/inv:merchant-elastic-banana-mainnet:INV-M-1002`,
    auth: true,
    fullPage: true,
    label: "INV-M-1002 partial ($7.50) and completion ($5.00) settlement",
  },
  {
    file: "06-invoice-sol-coingecko-INV-M-1003.png",
    url: `${BASE}/app/invoices/inv:merchant-elastic-banana-mainnet:INV-M-1003`,
    auth: true,
    fullPage: true,
    label: "INV-M-1003 SOL settlement valued via CoinGecko ($3.06)",
  },
  {
    file: "07-payment-sol-coingecko-EKVFas5M.png",
    url: `${BASE}/app/payments/pay:mainnet-beta:${SIGS.s3}:0`,
    auth: true,
    fullPage: true,
    label: "Historical CoinGecko SOL valuation record (EKVFas5M)",
  },
  {
    file: "08-invoice-approved-INV-M-1004.png",
    url: `${BASE}/app/invoices/inv:merchant-elastic-banana-mainnet:INV-M-1004`,
    auth: true,
    fullPage: true,
    label: "INV-M-1004 paid via merchant-approved allocation ($1.83)",
  },
  {
    file: "09-payment-unreferenced-sol-5ocPWccx.png",
    url: `${BASE}/app/payments/pay:mainnet-beta:${SIGS.s4}:0`,
    auth: true,
    fullPage: true,
    label: "Unreferenced SOL payment (184c received, 183c allocated, 1c excess)",
  },
  {
    file: "10-payments-all.png",
    url: `${BASE}/app/payments`,
    auth: true,
    fullPage: true,
    label: "All five finalized Mainnet payments reconciled",
  },
  {
    file: "11-investigation-timeline-full.png",
    url: `${BASE}/app/investigations/${INV_SCENARIO4_ENCODED}`,
    auth: true,
    fullPage: true,
    label: "Complete autonomous investigation timeline (resolved)",
  },
  {
    file: "12-investigation-pricing-and-recovery.png",
    url: `${BASE}/app/investigations/${INV_SCENARIO4_ENCODED}`,
    auth: true,
    fullPage: false,
    scrollToText: "get_historical_price",
    label: "Focused view: model-selected historical pricing tool and stall recovery",
  },
  {
    file: "13-investigation-gate-and-approval.png",
    url: `${BASE}/app/investigations/${INV_SCENARIO4_ENCODED}`,
    auth: true,
    fullPage: false,
    scrollToText: "Approved by operator:Hank",
    label: "Focused view: actual merchant approval, CoinGecko digest, and case journal",
  },
  {
    file: "13b-investigation-recovery-and-policy-gate.png",
    url: `${BASE}/app/investigations/${INV_SCENARIO4_ENCODED}`,
    auth: true,
    fullPage: false,
    scrollToText: "Resumed a previous execution",
    label: "Focused view: attempt 2 recovery, deterministic policy gate, proposal, and approval",
  },
  {
    file: "14-agent-tools-audit.png",
    url: `${BASE}/app/agent`,
    auth: true,
    fullPage: true,
    label: "Read-only agent tool surface and Mainnet tool call audit",
  },
  {
    file: "15-attention-queue-clear.png",
    url: `${BASE}/app/attention`,
    auth: true,
    fullPage: true,
    label: "Merchant attention queue clear after approval",
  },
  {
    file: "16-exceptions-resolved.png",
    url: `${BASE}/app/exceptions`,
    auth: true,
    fullPage: true,
    label: "Unidentified payment exception resolved",
  },
  {
    file: "17-accounting-journal.png",
    url: `${BASE}/app/journal`,
    auth: true,
    fullPage: true,
    label: "Immutable accounting journal with merchant approval entry",
  },
  {
    file: "18-explorer-tx1-usdc-exact.png",
    url: `https://explorer.solana.com/tx/${SIGS.s1}`,
    auth: false,
    fullPage: false,
    waitExtraMs: 3500,
    isExplorer: true,
    label: "Solana Explorer: Tx 1 exact 10.00 USDC finalized",
  },
  {
    file: "19-explorer-tx2a-usdc-partial.png",
    url: `https://explorer.solana.com/tx/${SIGS.s2a}`,
    auth: false,
    fullPage: false,
    waitExtraMs: 3500,
    isExplorer: true,
    label: "Solana Explorer: Tx 2a partial 7.50 USDC finalized",
  },
  {
    file: "20-explorer-tx2b-usdc-complete.png",
    url: `https://explorer.solana.com/tx/${SIGS.s2b}`,
    auth: false,
    fullPage: false,
    waitExtraMs: 3500,
    isExplorer: true,
    label: "Solana Explorer: Tx 2b completion 5.00 USDC finalized",
  },
  {
    file: "21-explorer-tx3-sol-historical.png",
    url: `https://explorer.solana.com/tx/${SIGS.s3}`,
    auth: false,
    fullPage: false,
    waitExtraMs: 3500,
    isExplorer: true,
    label: "Solana Explorer: Tx 3 referenced 0.05 SOL finalized",
  },
  {
    file: "22-explorer-tx4-sol-unreferenced.png",
    url: `https://explorer.solana.com/tx/${SIGS.s4}`,
    auth: false,
    fullPage: false,
    waitExtraMs: 3500,
    isExplorer: true,
    label: "Solana Explorer: Tx 4 unreferenced 0.03 SOL finalized",
  },
];

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function settle(page: Page, extraMs = 250): Promise<void> {
  await page.evaluate(() => document.fonts?.ready ?? Promise.resolve());
  await sleep(extraMs);
}

async function waitForExplorerReady(page: Page): Promise<void> {
  try {
    await page.waitForFunction(
      () => document.body.innerText.includes("Finalized") && document.body.innerText.includes("Signature"),
      { timeout: 15000 },
    );
  } catch {
    // Proceed after waitExtraMs if explorer UI text differs slightly; verified in capture report.
  }
}

async function smoothScrollDown(page: Page, stepPx: number, pauseMs: number, maxSteps = 20): Promise<void> {
  const height = await page.evaluate(() => Math.max(0, document.documentElement.scrollHeight - window.innerHeight));
  if (height <= 20) return;
  let y = 0;
  let steps = 0;
  while (y < height && steps < maxSteps) {
    y = Math.min(height, y + stepPx);
    await page.evaluate((target) => window.scrollTo({ top: target, behavior: "smooth" }), y);
    await sleep(pauseMs);
    steps++;
  }
}

async function openAuthedPage(browser: Browser, width: number, height: number, dpr: number): Promise<Page> {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: dpr });
  await page.setCookie({
    name: "lh_admin",
    value: TOKEN,
    domain: new URL(BASE).hostname,
    path: "/",
    httpOnly: true,
    secure: true,
  });
  return page;
}

interface ShotResult {
  readonly file: string;
  readonly label: string;
  readonly url: string;
  readonly status: number;
  readonly bytes: number;
  readonly sha256: string;
  readonly overflow: boolean;
  readonly consoleErrors: readonly string[];
  readonly explorerFinalized?: boolean;
}

interface RecordingResult {
  readonly file: string;
  readonly label: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly scenes: readonly string[];
}

async function captureScreenshots(browser: Browser): Promise<ShotResult[]> {
  const results: ShotResult[] = [];
  for (const spec of SHOTS) {
    const page = spec.auth
      ? await openAuthedPage(browser, 1440, 900, 2)
      : await browser.newPage();
    if (!spec.auth) await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });

    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => consoleErrors.push(String(err)));

    const res = await page.goto(spec.url, { waitUntil: spec.isExplorer ? "networkidle2" : "networkidle0", timeout: 45000 });
    const status = res?.status() ?? 0;
    if (spec.isExplorer) await waitForExplorerReady(page);
    await settle(page, spec.waitExtraMs ?? 250);

    if (spec.scrollToText) {
      await page.evaluate((needle) => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node) {
          if (node.textContent && node.textContent.includes(needle)) {
            const el = node.parentElement;
            if (el) {
              const rect = el.getBoundingClientRect();
              const target = Math.max(0, window.scrollY + rect.top - 180);
              window.scrollTo({ top: target, behavior: "instant" });
              return;
            }
          }
          node = walker.nextNode();
        }
      }, spec.scrollToText);
      await sleep(250);
    }

    const metrics = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
      text: document.body.innerText,
    }));

    const outPath = join(SHOT_DIR, spec.file);
    await page.screenshot({ path: outPath, type: "png", fullPage: spec.fullPage });
    await page.close();

    const bytes = statSync(outPath).size;
    const sha256 = sha256File(outPath);
    const explorerFinalized = spec.isExplorer
      ? metrics.text.includes("Finalized") && metrics.text.includes("Success")
      : undefined;

    results.push({
      file: `screenshots/${spec.file}`,
      label: spec.label,
      url: spec.url,
      status,
      bytes,
      sha256,
      overflow: metrics.overflow,
      consoleErrors: spec.isExplorer ? [] : consoleErrors,
      ...(explorerFinalized !== undefined ? { explorerFinalized } : {}),
    });
    process.stdout.write(`  [png] ${spec.file} (${(bytes / 1024).toFixed(0)} KB, HTTP ${status})\n`);

    if (!spec.isExplorer && (status >= 400 || metrics.overflow || consoleErrors.length > 0)) {
      throw new Error(`QA failure on ${spec.file}: status=${status} overflow=${metrics.overflow} errors=${consoleErrors.join("; ")}`);
    }
    if (spec.isExplorer && !explorerFinalized) {
      throw new Error(`Explorer verification text missing on ${spec.file}`);
    }
  }
  return results;
}

async function recordClip(
  browser: Browser,
  file: string,
  label: string,
  auth: boolean,
  scenes: readonly string[],
  choreography: (page: Page) => Promise<void>,
): Promise<RecordingResult> {
  const page = auth
    ? await openAuthedPage(browser, 1920, 1080, 1)
    : await browser.newPage();
  if (!auth) await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });

  const outPath = join(VID_DIR, file);
  const recorder = await page.screencast({
    path: outPath as `${string}.mp4`,
    ffmpegPath: FFMPEG,
    format: "mp4",
    fps: 25,
    quality: 22,
  });

  try {
    await choreography(page);
  } finally {
    await recorder.stop();
    await page.close();
  }

  const bytes = statSync(outPath).size;
  const sha256 = sha256File(outPath);
  process.stdout.write(`  [mp4] ${file} (${(bytes / 1024 / 1024).toFixed(2)} MB)\n`);
  return { file: `recordings/${file}`, label, bytes, sha256, scenes };
}

async function main(): Promise<void> {
  if (!TOKEN) {
    console.error("ADMIN_TOKEN is required in the environment.");
    process.exit(1);
  }
  mkdirSync(SHOT_DIR, { recursive: true });
  mkdirSync(VID_DIR, { recursive: true });

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--force-color-profile=srgb"],
  });

  try {
    console.log("Capturing high-resolution Mainnet screenshots...");
    const screenshots = await captureScreenshots(browser);

    console.log("\nRecording 1920x1080 Mainnet video walkthroughs...");
    const recordings: RecordingResult[] = [];

    recordings.push(
      await recordClip(
        browser,
        "01-mainnet-dashboard-and-settlements.mp4",
        "Mainnet dashboard, exact USDC, partial + completion USDC, and CoinGecko SOL valuation",
        true,
        [
          "Mainnet dashboard (/app)",
          "Invoices list (/app/invoices)",
          "Exact USDC settlement (INV-M-1001)",
          "Partial and completion settlement (INV-M-1002)",
          "Historical CoinGecko SOL valuation (INV-M-1003 & EKVFas5M)",
        ],
        async (page) => {
          await page.goto(`${BASE}/app`, { waitUntil: "networkidle0" });
          await settle(page, 1800);
          await smoothScrollDown(page, 450, 900, 4);

          await page.goto(`${BASE}/app/invoices`, { waitUntil: "networkidle0" });
          await settle(page, 1800);

          await page.goto(`${BASE}/app/invoices/inv:merchant-elastic-banana-mainnet:INV-M-1001`, { waitUntil: "networkidle0" });
          await settle(page, 1800);
          await smoothScrollDown(page, 450, 800, 3);

          await page.goto(`${BASE}/app/invoices/inv:merchant-elastic-banana-mainnet:INV-M-1002`, { waitUntil: "networkidle0" });
          await settle(page, 1800);
          await smoothScrollDown(page, 450, 800, 3);

          await page.goto(`${BASE}/app/invoices/inv:merchant-elastic-banana-mainnet:INV-M-1003`, { waitUntil: "networkidle0" });
          await settle(page, 1600);

          await page.goto(`${BASE}/app/payments/pay:mainnet-beta:${SIGS.s3}:0`, { waitUntil: "networkidle0" });
          await settle(page, 1800);
          await smoothScrollDown(page, 450, 900, 3);
          await sleep(1000);
        },
      ),
    );

    recordings.push(
      await recordClip(
        browser,
        "02-autonomous-investigation-recovery-approval.mp4",
        "Autonomous investigation timeline, model-selected historical pricing, stall recovery, policy gate, and merchant approval",
        true,
        [
          "Investigations queue (/app/investigations)",
          "Scenario 4 investigation timeline (Turns 1-6, get_historical_price, stall & attempt 2 recovery, policy gate, operator:Hank approval)",
          "Read-only agent tool surface and audit (/app/agent)",
        ],
        async (page) => {
          await page.goto(`${BASE}/app/investigations`, { waitUntil: "networkidle0" });
          await settle(page, 1600);

          await page.goto(`${BASE}/app/investigations/${INV_SCENARIO4_ENCODED}`, { waitUntil: "networkidle0" });
          await settle(page, 2000);
          await smoothScrollDown(page, 420, 1200, 18);
          await sleep(1600);

          await page.goto(`${BASE}/app/agent`, { waitUntil: "networkidle0" });
          await settle(page, 1800);
          await smoothScrollDown(page, 450, 900, 4);
          await sleep(1000);
        },
      ),
    );

    recordings.push(
      await recordClip(
        browser,
        "03-final-ledger-and-journal.mp4",
        "Resolved attention queue, resolved exception, final INV-M-1004, 1c excess payment, and immutable accounting journal",
        true,
        [
          "Attention queue clear (/app/attention)",
          "Resolved exception (/app/exceptions)",
          "INV-M-1004 settled (/app/invoices/...INV-M-1004)",
          "Payment 5ocPWccx (184c received, 183c allocated, 1c excess)",
          "Immutable accounting journal (/app/journal)",
        ],
        async (page) => {
          await page.goto(`${BASE}/app/attention`, { waitUntil: "networkidle0" });
          await settle(page, 1600);

          await page.goto(`${BASE}/app/exceptions`, { waitUntil: "networkidle0" });
          await settle(page, 1600);

          await page.goto(`${BASE}/app/invoices/inv:merchant-elastic-banana-mainnet:INV-M-1004`, { waitUntil: "networkidle0" });
          await settle(page, 1800);
          await smoothScrollDown(page, 450, 800, 3);

          await page.goto(`${BASE}/app/payments/pay:mainnet-beta:${SIGS.s4}:0`, { waitUntil: "networkidle0" });
          await settle(page, 1800);
          await smoothScrollDown(page, 450, 800, 3);

          await page.goto(`${BASE}/app/journal`, { waitUntil: "networkidle0" });
          await settle(page, 1800);
          await smoothScrollDown(page, 450, 1000, 8);
          await sleep(1200);
        },
      ),
    );

    recordings.push(
      await recordClip(
        browser,
        "04-solana-explorer-five-finalized-txs.mp4",
        "Solana Explorer verification of all five finalized Mainnet-beta transactions",
        false,
        [
          `Tx 1 exact 10.00 USDC (${SIGS.s1.slice(0, 12)})`,
          `Tx 2a partial 7.50 USDC (${SIGS.s2a.slice(0, 12)})`,
          `Tx 2b completion 5.00 USDC (${SIGS.s2b.slice(0, 12)})`,
          `Tx 3 referenced 0.05 SOL (${SIGS.s3.slice(0, 12)})`,
          `Tx 4 unreferenced 0.03 SOL (${SIGS.s4.slice(0, 12)})`,
        ],
        async (page) => {
          for (const sig of [SIGS.s1, SIGS.s2a, SIGS.s2b, SIGS.s3, SIGS.s4]) {
            await page.goto(`https://explorer.solana.com/tx/${sig}`, { waitUntil: "networkidle2", timeout: 45000 });
            await waitForExplorerReady(page);
            await settle(page, 2600);
            await smoothScrollDown(page, 500, 900, 2);
            await sleep(800);
          }
        },
      ),
    );

    const report = {
      capturedAt: new Date().toISOString(),
      network: "mainnet-beta",
      baseOrigin: BASE,
      viewportScreenshots: "1440x900 @2x PNG",
      viewportRecordings: "1920x1080 25fps H.264 MP4",
      credentialsRedacted: true,
      preApprovalStateFabricated: false,
      screenshots,
      recordings,
    };
    writeFileSync(join(OUT_ROOT, "video-capture-report.json"), JSON.stringify(report, null, 2));
    console.log(`\nCaptured ${screenshots.length} PNGs and ${recordings.length} MP4s cleanly.`);
  } finally {
    await browser.close();
  }
}

await main();
