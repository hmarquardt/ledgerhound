/**
 * Deterministic 1920x1080 30fps preview renderer for LedgerHound.
 *
 * Uses Chrome (puppeteer-core) to render crisp LedgerHound warm-ivory & forest-green
 * graphic overlays (opening title card, lower thirds, evidence callouts, closing card)
 * and FFmpeg to composite authentic Mainnet browser recordings & Retina PNG stills
 * synchronized to the exact verified Marin narration durations in scene-manifest.json.
 *
 * Muxes the single deterministic H.264 video stream with all three loudness-matched
 * soundtrack mixes (restrained, moderate, cinematic) plus embedded SRT captions.
 *
 * Usage:
 *   node video/scripts/render_previews.ts
 */

import puppeteer from "puppeteer-core";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const VIDEO_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_DIR = resolve(VIDEO_DIR, "..");
const CACHE_DIR = resolve(VIDEO_DIR, "cache");
const OVERLAY_DIR = resolve(CACHE_DIR, "overlays");
const SEG_DIR = resolve(CACHE_DIR, "segments");
const OUT_DIR = resolve(VIDEO_DIR, "out");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

interface SceneEntry {
  readonly id: string;
  readonly index: number;
  readonly title: string;
  readonly chapter: string;
  readonly start_s: number;
  readonly end_s: number;
  readonly scene_duration_s: number;
  readonly speech_start_s: number;
  readonly speech_end_s: number;
  readonly lead_in_s: number;
  readonly tail_pad_s: number;
  readonly lower_third: { readonly kicker: string; readonly title: string; readonly detail: string };
  readonly attribution_badge: string;
  readonly callout: { readonly show_from_pct: number; readonly show_to_pct: number; readonly label: string; readonly text: string };
}

interface SceneManifest {
  readonly project: string;
  readonly tagline: string;
  readonly total_duration_s: number;
  readonly scenes: readonly SceneEntry[];
}

function runFfmpeg(args: string[]): void {
  execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], { stdio: "inherit" });
}

function escHtml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function buildTitleCardHtml(brandSvg: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{width:1920px;height:1080px;background:#FAF7F0;color:#1B1A17;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Helvetica,Arial,sans-serif;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden}
    .frame{width:1680px;height:860px;background:#FFFFFF;border:2px solid #E4DED2;border-radius:28px;box-shadow:0 24px 60px -24px rgba(15,46,34,.16);padding:88px 104px;display:flex;flex-direction:column;justify-content:space-between;position:relative}
    .top-bar{display:flex;align-items:center;justify-content:space-between}
    .brand{display:flex;align-items:center;gap:22px}
    .brand svg{width:64px;height:64px;border-radius:14px}
    .brand-text{font-size:28px;font-weight:700;color:#0F2E22;letter-spacing:-0.02em}
    .brand-sub{font-size:20px;color:#6E6862;font-weight:500;margin-left:10px}
    .pill{background:#EDF6F0;border:1.5px solid #BFDCC8;color:#1B4D38;font-size:19px;font-weight:700;letter-spacing:0.06em;padding:12px 24px;border-radius:999px;text-transform:uppercase}
    .hero{margin:auto 0}
    h1{font-size:88px;line-height:1.06;font-weight:800;letter-spacing:-0.03em;color:#0F2E22;max-width:1360px}
    .sub{margin-top:28px;font-size:34px;line-height:1.4;color:#3D3A34;max-width:1240px;font-weight:450}
    .accent-rule{width:110px;height:6px;background:#1B4D38;border-radius:4px;margin-bottom:32px}
    .footer{display:flex;align-items:center;justify-content:space-between;border-top:2px solid #E4DED2;padding-top:30px;font-size:22px;color:#6E6862}
    .metrics{display:flex;gap:36px;font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,monospace;color:#1B4D38;font-weight:600;font-size:21px}
  </style></head><body>
    <div class="frame">
      <div class="top-bar">
        <div class="brand">${brandSvg}<div><span class="brand-text">LedgerHound</span><span class="brand-sub">· Elastic Banana</span></div></div>
        <div class="pill">Solana Mainnet-Beta Proof</div>
      </div>
      <div class="hero">
        <div class="accent-rule"></div>
        <h1>You run your business.<br/>We’ll follow the money.</h1>
        <p class="sub">Autonomous crypto accounts receivable on Solana — verified on-chain, valued historically via CoinGecko, and always approved by the business owner.</p>
      </div>
      <div class="footer">
        <div>CoinGecko × Superteam Long Tail Hackathon · AI Agents Track</div>
        <div class="metrics"><span>NONCUSTODIAL</span><span>·</span><span>5 FINALIZED MAINNET TXS</span><span>·</span><span>ZERO SIGNING KEYS</span></div>
      </div>
    </div>
  </body></html>`;
}

function buildClosingCardHtml(brandSvg: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{width:1920px;height:1080px;background:#0F2E22;color:#FAF7F0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Helvetica,Arial,sans-serif;display:flex;align-items:center;justify-content:center}
    .card{width:1680px;height:860px;background:#FAF7F0;color:#1B1A17;border-radius:28px;padding:86px 104px;display:flex;flex-direction:column;justify-content:space-between;box-shadow:0 30px 80px rgba(0,0,0,.35)}
    .top{display:flex;align-items:center;justify-content:space-between}
    .brand{display:flex;align-items:center;gap:22px}
    .brand svg{width:64px;height:64px;border-radius:14px}
    .name{font-size:32px;font-weight:800;color:#0F2E22}
    .badge{background:#0F2E22;color:#FAF7F0;font-size:18px;font-weight:700;letter-spacing:0.06em;padding:12px 24px;border-radius:999px;text-transform:uppercase}
    .mid{margin:auto 0}
    h1{font-size:82px;line-height:1.08;font-weight:800;letter-spacing:-0.03em;color:#0F2E22}
    .links{margin-top:42px;display:grid;grid-template-columns:1fr 1fr;gap:24px}
    .link-box{background:#FFFFFF;border:2px solid #E4DED2;border-left:8px solid #1B4D38;border-radius:14px;padding:26px 32px}
    .link-label{font-size:16px;font-weight:700;letter-spacing:0.08em;color:#6E6862;text-transform:uppercase;margin-bottom:8px}
    .link-val{font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,monospace;font-size:28px;font-weight:700;color:#0F2E22}
    .bot{display:flex;align-items:center;justify-content:space-between;border-top:2px solid #E4DED2;padding-top:28px;font-size:21px;color:#3D3A34}
    .stats{font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,monospace;color:#1B4D38;font-weight:700}
  </style></head><body>
    <div class="card">
      <div class="top">
        <div class="brand">${brandSvg}<div class="name">LedgerHound · Elastic Banana</div></div>
        <div class="badge">AI Agents Track · Open Source</div>
      </div>
      <div class="mid">
        <h1>You run your business.<br/>We’ll follow the money.</h1>
        <div class="links">
          <div class="link-box">
            <div class="link-label">Public Read-Only Devnet Demo</div>
            <div class="link-val">ledgerhound.elasticbanana.com</div>
          </div>
          <div class="link-box">
            <div class="link-label">Source Code &amp; Verified Mainnet Evidence</div>
            <div class="link-val">github.com/hmarquardt/ledgerhound</div>
          </div>
        </div>
      </div>
      <div class="bot">
        <div>Historical Pricing by CoinGecko API · Built on Solana &amp; Cloudflare Workers</div>
        <div class="stats">148 TESTS PASSING · $27.40 CONSERVED · NONCUSTODIAL</div>
      </div>
    </div>
  </body></html>`;
}

function buildSceneOverlayHtml(scene: SceneEntry, showCallout: boolean): string {
  const calloutHtml = showCallout
    ? `<div class="callout">
         <div class="callout-label">${escHtml(scene.callout.label)}</div>
         <div class="callout-text">${escHtml(scene.callout.text)}</div>
       </div>`
    : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}
    html,body{width:1920px;height:1080px;background:transparent;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Helvetica,Arial,sans-serif;position:relative;overflow:hidden}
    .top-left{position:absolute;top:24px;left:32px;background:rgba(15,46,34,0.93);color:#FAF7F0;border:1.5px solid rgba(205,231,216,0.35);padding:10px 20px;border-radius:999px;font-size:16px;font-weight:700;letter-spacing:0.08em;box-shadow:0 8px 24px rgba(15,46,34,.22)}
    .top-right{position:absolute;top:24px;right:32px;background:rgba(250,247,240,0.95);color:#1B4D38;border:1.5px solid #CDE7D8;padding:10px 20px;border-radius:999px;font-size:15px;font-weight:650;box-shadow:0 8px 24px rgba(15,46,34,.14)}
    .lower-third{position:absolute;bottom:124px;left:32px;max-width:780px;background:rgba(250,247,240,0.96);border:1.5px solid #D3CBBB;border-left:8px solid #1B4D38;border-radius:14px;padding:16px 24px;box-shadow:0 14px 34px rgba(15,46,34,.18)}
    .lt-kicker{font-size:13px;font-weight:800;letter-spacing:0.09em;color:#2D6A4F;text-transform:uppercase;margin-bottom:4px}
    .lt-title{font-size:24px;font-weight:800;color:#0F2E22;line-height:1.2}
    .lt-detail{margin-top:5px;font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,monospace;font-size:15px;font-weight:600;color:#3D3A34}
    .callout{position:absolute;bottom:124px;right:32px;max-width:560px;background:rgba(15,46,34,0.95);color:#FAF7F0;border:1.5px solid #40916C;border-left:8px solid #B7791F;border-radius:14px;padding:16px 24px;box-shadow:0 14px 34px rgba(0,0,0,.28)}
    .callout-label{font-size:13px;font-weight:800;letter-spacing:0.09em;color:#EBD9AC;text-transform:uppercase;margin-bottom:5px}
    .callout-text{font-size:18px;font-weight:500;line-height:1.38;color:#FAF7F0}
  </style></head><body>
    <div class="top-left">${escHtml(scene.chapter)}</div>
    <div class="top-right">${escHtml(scene.attribution_badge)}</div>
    <div class="lower-third">
      <div class="lt-kicker">${escHtml(scene.lower_third.kicker)}</div>
      <div class="lt-title">${escHtml(scene.lower_third.title)}</div>
      <div class="lt-detail">${escHtml(scene.lower_third.detail)}</div>
    </div>
    ${calloutHtml}
  </body></html>`;
}

async function renderOverlays(manifest: SceneManifest): Promise<void> {
  mkdirSync(OVERLAY_DIR, { recursive: true });
  mkdirSync(OUT_DIR, { recursive: true });
  const brandSvg = readFileSync(resolve(REPO_DIR, "public/brand-mark.svg"), "utf8");

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--force-color-profile=srgb"],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });

    await page.setContent(buildTitleCardHtml(brandSvg), { waitUntil: "load" });
    await page.screenshot({ path: resolve(OVERLAY_DIR, "title-card.png"), type: "png" });
    await page.screenshot({ path: resolve(OUT_DIR, "thumbnail.png"), type: "png" });

    await page.setContent(buildClosingCardHtml(brandSvg), { waitUntil: "load" });
    await page.screenshot({ path: resolve(OVERLAY_DIR, "closing-card.png"), type: "png" });

    for (const sc of manifest.scenes) {
      await page.setContent(buildSceneOverlayHtml(sc, false), { waitUntil: "load" });
      await page.screenshot({ path: resolve(OVERLAY_DIR, `ov-${sc.id}-base.png`), type: "png", omitBackground: true });
      await page.setContent(buildSceneOverlayHtml(sc, true), { waitUntil: "load" });
      await page.screenshot({ path: resolve(OVERLAY_DIR, `ov-${sc.id}-callout.png`), type: "png", omitBackground: true });
    }
    await page.close();
  } finally {
    await browser.close();
  }
}

interface SubClip {
  readonly kind: "png" | "mp4";
  readonly path: string;
  readonly dur: number;
  readonly inS?: number;
  readonly pan?: "top" | "center" | "slow_scroll";
}

function renderSubClip(clip: SubClip, outMp4: string): void {
  const frames = Math.max(15, Math.round(clip.dur * 30));
  if (clip.kind === "mp4") {
    const ss = (clip.inS ?? 0).toFixed(3);
    runFfmpeg([
      "-ss", ss,
      "-t", clip.dur.toFixed(3),
      "-i", clip.path,
      "-vf", "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=#FAF7F0,fps=30,format=yuv420p",
      "-an", "-c:v", "libx264", "-preset", "fast", "-crf", "16", "-pix_fmt", "yuv420p",
      outMp4,
    ]);
    return;
  }

  // High-resolution PNG still -> smooth 30fps motion (gentle pan/zoom onto crisp LedgerHound UI)
  // Scale width to 1920 preserving aspect ratio, pad height if <1080, or smoothly pan down tall full-page PNGs.
  const vf =
    clip.pan === "slow_scroll"
      ? `scale=1920:-2,pad=1920:max(1080\\,ih):0:0:color=#FAF7F0,crop=1920:1080:0:'min(ih-1080, (ih-1080)*t/${Math.max(1, clip.dur).toFixed(2)})',fps=30,format=yuv420p`
      : clip.pan === "top"
        ? `scale=1920:-2,pad=1920:max(1080\\,ih):0:0:color=#FAF7F0,crop=1920:1080:0:0,fps=30,format=yuv420p`
        : `scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=#FAF7F0,fps=30,format=yuv420p`;

  runFfmpeg([
    "-loop", "1",
    "-t", clip.dur.toFixed(3),
    "-i", clip.path,
    "-vf", vf,
    "-frames:v", String(frames),
    "-an", "-c:v", "libx264", "-preset", "fast", "-crf", "16", "-pix_fmt", "yuv420p",
    outMp4,
  ]);
}

function concatClips(paths: string[], outMp4: string, exactDur: number): void {
  const listFile = `${outMp4}.txt`;
  writeFileSync(listFile, paths.map((p) => `file '${p}'`).join("\n") + "\n");
  runFfmpeg([
    "-f", "concat", "-safe", "0", "-i", listFile,
    "-t", exactDur.toFixed(3),
    "-vf", "fps=30,format=yuv420p",
    "-an", "-c:v", "libx264", "-preset", "fast", "-crf", "16", "-pix_fmt", "yuv420p",
    outMp4,
  ]);
}

function buildSceneVideo(sc: SceneEntry): string {
  const EV = resolve(REPO_DIR, "evidence/phase4-mainnet");
  const REC = (f: string) => resolve(EV, "recordings", f);
  const PNG = (f: string) => resolve(EV, "screenshots", f);
  const D = sc.scene_duration_s;

  let plan: SubClip[] = [];
  if (sc.id === "scene-01") {
    const titleDur = Math.min(3.4, Math.max(2.6, sc.lead_in_s + 0.6));
    const dashMp4Dur = Math.min(7.8, (D - titleDur) * 0.55);
    const dashPngDur = Math.max(2.0, D - titleDur - dashMp4Dur + 0.2);
    plan = [
      { kind: "png", path: resolve(OVERLAY_DIR, "title-card.png"), dur: titleDur },
      { kind: "mp4", path: REC("01-mainnet-dashboard-and-settlements.mp4"), inS: 0.0, dur: dashMp4Dur },
      { kind: "png", path: PNG("01-mainnet-dashboard.png"), dur: dashPngDur, pan: "slow_scroll" },
    ];
  } else if (sc.id === "scene-02") {
    const d1 = D * 0.30;
    const d2 = D * 0.22;
    const d3 = D * 0.20;
    const d4 = D - d1 - d2 - d3 + 0.2;
    plan = [
      { kind: "mp4", path: REC("01-mainnet-dashboard-and-settlements.mp4"), inS: 8.0, dur: Math.min(11.0, d1) },
      { kind: "png", path: PNG("03-invoice-exact-usdc-INV-M-1001.png"), dur: d2, pan: "top" },
      { kind: "png", path: PNG("04-payment-exact-usdc-2rUNGfbL.png"), dur: d3, pan: "top" },
      { kind: "png", path: PNG("05-invoice-partial-complete-INV-M-1002.png"), dur: d4, pan: "top" },
    ];
  } else if (sc.id === "scene-03") {
    const d1 = Math.min(8.2, D * 0.34);
    const d2 = D * 0.24;
    const d3 = D - d1 - d2 + 0.2;
    plan = [
      { kind: "mp4", path: REC("01-mainnet-dashboard-and-settlements.mp4"), inS: 21.0, dur: d1 },
      { kind: "png", path: PNG("06-invoice-sol-coingecko-INV-M-1003.png"), dur: d2, pan: "top" },
      { kind: "png", path: PNG("07-payment-sol-coingecko-EKVFas5M.png"), dur: d3, pan: "slow_scroll" },
    ];
  } else if (sc.id === "scene-04") {
    const d1 = Math.min(14.0, D * 0.44);
    const d2 = D * 0.34;
    const d3 = D - d1 - d2 + 0.2;
    plan = [
      { kind: "mp4", path: REC("02-autonomous-investigation-recovery-approval.mp4"), inS: 0.0, dur: d1 },
      { kind: "png", path: PNG("12-investigation-pricing-and-recovery.png"), dur: d2, pan: "top" },
      { kind: "png", path: PNG("14-agent-tools-audit.png"), dur: d3, pan: "slow_scroll" },
    ];
  } else if (sc.id === "scene-05") {
    const d1 = D * 0.34;
    const d2 = D * 0.22;
    const d3 = D * 0.20;
    const d4 = D - d1 - d2 - d3 + 0.2;
    plan = [
      { kind: "png", path: PNG("13b-investigation-recovery-and-policy-gate.png"), dur: d1, pan: "top" },
      { kind: "png", path: PNG("13-investigation-gate-and-approval.png"), dur: d2, pan: "top" },
      { kind: "png", path: PNG("08-invoice-approved-INV-M-1004.png"), dur: d3, pan: "top" },
      { kind: "png", path: PNG("09-payment-unreferenced-sol-5ocPWccx.png"), dur: d4, pan: "slow_scroll" },
    ];
  } else if (sc.id === "scene-06") {
    const d1 = Math.min(9.0, D * 0.34);
    const d2 = D * 0.16;
    const d3 = D * 0.12;
    const d4 = D * 0.12;
    const d5 = D * 0.12;
    const d6 = D - d1 - d2 - d3 - d4 - d5 + 0.2;
    plan = [
      { kind: "mp4", path: REC("03-final-ledger-and-journal.mp4"), inS: 17.0, dur: d1 },
      { kind: "png", path: PNG("18-explorer-tx1-usdc-exact.png"), dur: d2 },
      { kind: "png", path: PNG("19-explorer-tx2a-usdc-partial.png"), dur: d3 },
      { kind: "png", path: PNG("20-explorer-tx2b-usdc-complete.png"), dur: d4 },
      { kind: "png", path: PNG("21-explorer-tx3-sol-historical.png"), dur: d5 },
      { kind: "png", path: PNG("22-explorer-tx4-sol-unreferenced.png"), dur: d6 },
    ];
  } else {
    const d1 = Math.min(4.2, D * 0.28);
    const d2 = D - d1 + 0.2;
    plan = [
      { kind: "png", path: PNG("15-attention-queue-clear.png"), dur: d1, pan: "top" },
      { kind: "png", path: resolve(OVERLAY_DIR, "closing-card.png"), dur: d2 },
    ];
  }

  const subPaths: string[] = [];
  plan.forEach((clip, idx) => {
    const out = resolve(SEG_DIR, `${sc.id}-sub-${idx}.mp4`);
    renderSubClip(clip, out);
    subPaths.push(out);
  });

  const baseMp4 = resolve(SEG_DIR, `${sc.id}-base.mp4`);
  concatClips(subPaths, baseMp4, D);

  // Composite LedgerHound lower-third & evidence callout overlays cleanly over footage
  // Skip overlay during Scene 1 opening title card and Scene 7 closing card so cards stay spotless.
  const finalSceneMp4 = resolve(SEG_DIR, `${sc.id}-final.mp4`);
  const ovBase = resolve(OVERLAY_DIR, `ov-${sc.id}-base.png`);
  const ovCallout = resolve(OVERLAY_DIR, `ov-${sc.id}-callout.png`);

  const ovStart = sc.id === "scene-01" ? Math.min(3.5, Math.max(2.8, sc.lead_in_s + 0.7)) : 0.35;
  const ovEnd = sc.id === "scene-07" ? Math.min(4.0, D * 0.27) : Math.max(ovStart + 1.0, D - 0.35);
  const callStart = Math.max(ovStart + 0.5, D * sc.callout.show_from_pct);
  const callEnd = Math.min(ovEnd, D * sc.callout.show_to_pct);

  if (sc.id === "scene-07") {
    // Scene 7 shows clean clear-queue footage then full architectural closing card with zero competing lower-third.
    runFfmpeg([
      "-i", baseMp4,
      "-c:v", "copy",
      finalSceneMp4,
    ]);
    return finalSceneMp4;
  }

  const fc =
    `[0:v][1:v]overlay=0:0:enable='between(t,${ovStart.toFixed(2)},${callStart.toFixed(2)})'[v1];` +
    `[v1][2:v]overlay=0:0:enable='between(t,${callStart.toFixed(2)},${callEnd.toFixed(2)})'[v2];` +
    `[v2][1:v]overlay=0:0:enable='between(t,${callEnd.toFixed(2)},${ovEnd.toFixed(2)})'[vout]`;

  runFfmpeg([
    "-i", baseMp4,
    "-i", ovBase,
    "-i", ovCallout,
    "-filter_complex", fc,
    "-map", "[vout]",
    "-c:v", "libx264", "-preset", "fast", "-crf", "16", "-pix_fmt", "yuv420p",
    finalSceneMp4,
  ]);
  return finalSceneMp4;
}

interface SrtCue {
  readonly index: number;
  readonly startS: number;
  readonly endS: number;
  readonly text: string;
}

function parseSrtTime(tc: string): number {
  const m = /(\d+):(\d+):(\d+),(\d+)/.exec(tc.trim());
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

function parseSrt(srtText: string): SrtCue[] {
  const blocks = srtText.trim().split(/\r?\n\r?\n/);
  const cues: SrtCue[] = [];
  for (const b of blocks) {
    const lines = b.trim().split(/\r?\n/);
    if (lines.length < 3) continue;
    const times = lines[1]?.split("-->") ?? [];
    if (times.length !== 2) continue;
    cues.push({
      index: Number(lines[0]),
      startS: parseSrtTime(times[0]!),
      endS: parseSrtTime(times[1]!),
      text: lines.slice(2).join(" "),
    });
  }
  return cues;
}

async function renderCaptionPngs(cues: readonly SrtCue[], outDir: string): Promise<string[]> {
  mkdirSync(outDir, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--force-color-profile=srgb"],
  });
  const paths: string[] = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1920, height: 112, deviceScaleFactor: 1 });
    for (const cue of cues) {
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>
        *{box-sizing:border-box;margin:0;padding:0}
        html,body{width:1920px;height:112px;background:transparent;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Helvetica,Arial,sans-serif}
        .bar{background:rgba(15,46,34,0.92);color:#FAF7F0;border:1.5px solid rgba(205,231,216,0.35);border-radius:12px;padding:14px 32px;font-size:26px;font-weight:600;line-height:1.28;letter-spacing:-0.01em;max-width:1540px;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,0.30)}
      </style></head><body><div class="bar">${escHtml(cue.text)}</div></body></html>`;
      await page.setContent(html, { waitUntil: "load" });
      const p = resolve(outDir, `cue-${String(cue.index).padStart(3, "0")}.png`);
      await page.screenshot({ path: p, type: "png", omitBackground: true });
      paths.push(p);
    }
    await page.close();
  } finally {
    await browser.close();
  }
  return paths;
}

async function main(): Promise<void> {
  mkdirSync(SEG_DIR, { recursive: true });
  mkdirSync(OUT_DIR, { recursive: true });
  const skipScenes = process.argv.includes("--skip-scenes");

  const manifest = JSON.parse(readFileSync(resolve(VIDEO_DIR, "scene-manifest.json"), "utf8")) as SceneManifest;
  const concatRaw = resolve(CACHE_DIR, "video-concat-raw.mp4");

  if (!skipScenes || !existsSync(concatRaw)) {
    console.log(`Rendering LedgerHound overlays and 7 scenes (${manifest.total_duration_s.toFixed(2)}s)...`);
    await renderOverlays(manifest);

    const sceneMp4s: string[] = [];
    for (const sc of manifest.scenes) {
      process.stdout.write(`  [scene] ${sc.id} (${sc.scene_duration_s.toFixed(2)}s)...\n`);
      sceneMp4s.push(buildSceneVideo(sc));
    }
    const listPath = resolve(CACHE_DIR, "video-scenes.txt");
    writeFileSync(listPath, sceneMp4s.map((p) => `file '${p}'`).join("\n") + "\n");
    runFfmpeg(["-f", "concat", "-safe", "0", "-i", listPath, "-c:v", "copy", concatRaw]);
  } else {
    console.log("Reusing rendered video-concat-raw.mp4 (--skip-scenes)...");
  }

  const srtAbs = resolve(VIDEO_DIR, "captions.srt");
  const cues = parseSrt(readFileSync(srtAbs, "utf8"));
  console.log(`Rendering ${cues.length} crisp Chrome caption overlays...`);
  const capDir = resolve(CACHE_DIR, "captions");
  const capPngs = await renderCaptionPngs(cues, capDir);

  const filterLines: string[] = [];
  const inputArgs: string[] = ["-i", concatRaw];
  let prev = "[0:v]";
  cues.forEach((cue, i) => {
    inputArgs.push("-i", capPngs[i]!);
    const out = i === cues.length - 1 ? "[vcap]" : `[v${i}]`;
    filterLines.push(`${prev}[${i + 1}:v]overlay=0:956:enable='between(t,${cue.startS.toFixed(3)},${cue.endS.toFixed(3)})'${out}`);
    prev = out;
  });
  filterLines.push("[vcap]fps=30,format=yuv420p[vout]");
  const filterScript = resolve(CACHE_DIR, "captions-filter.txt");
  writeFileSync(filterScript, filterLines.join(";\n") + "\n");

  const videoMaster = resolve(CACHE_DIR, "video-master-captioned.mp4");
  console.log("Encoding 1920x1080 30fps H.264 High@L4.1 video master with synchronized captions...");
  runFfmpeg([
    ...inputArgs,
    "-filter_complex", filterLines.join(";"),
    "-map", "[vout]",
    "-t", manifest.total_duration_s.toFixed(3),
    "-c:v", "libx264", "-profile:v", "high", "-level:v", "4.1",
    "-preset", "medium", "-crf", "19", "-pix_fmt", "yuv420p",
    "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
    "-an",
    videoMaster,
  ]);

  // Mux the exact same deterministic H.264 video master with all 3 loudness-matched soundtrack mixes
  const previews: Array<{ mix: string; file: string; bytes: number; sha256: string }> = [];
  for (const mix of ["restrained", "moderate", "cinematic"] as const) {
    const audioWav = resolve(CACHE_DIR, `master-${mix}.wav`);
    const outMp4 = resolve(OUT_DIR, `ledgerhound-preview-${mix}.mp4`);
    runFfmpeg([
      "-i", videoMaster,
      "-i", audioWav,
      "-i", srtAbs,
      "-map", "0:v:0", "-map", "1:a:0", "-map", "2:s:0",
      "-c:v", "copy",
      "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
      "-c:s", "mov_text", "-metadata:s:s:0", "language=eng",
      "-movflags", "+faststart",
      "-t", manifest.total_duration_s.toFixed(3),
      outMp4,
    ]);
    const bytes = statSync(outMp4).size;
    previews.push({ mix, file: `out/ledgerhound-preview-${mix}.mp4`, bytes, sha256: sha256(outMp4) });
    console.log(`  [preview] out/ledgerhound-preview-${mix}.mp4 (${(bytes / 1024 / 1024).toFixed(2)} MB)`);
  }

  writeFileSync(resolve(OUT_DIR, "render-manifest.json"), JSON.stringify({
    renderedAt: new Date().toISOString(),
    resolution: "1920x1080",
    fps: 30,
    durationSeconds: manifest.total_duration_s,
    previews,
  }, null, 2) + "\n");
  console.log("\nRendered all 3 complete 1080p review previews cleanly.");
}

await main();
