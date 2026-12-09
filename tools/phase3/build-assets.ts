/**
 * Builds the committed brand assets: SVG logo files and the 1200x630 social preview.
 *
 * The SVGs are the same shapes the page renders inline, written out so they can be used elsewhere
 * (a submission form, a slide). The OG image is rendered in real Chrome from the same tokens, so
 * it cannot drift from the product's typography and colour.
 *
 *   node tools/phase3/build-assets.ts
 */

import puppeteer from "puppeteer-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { FAVICON_SVG, architectureDiagram, brandMark, brandMarkInner } from "../../src/api/brand.ts";

mkdirSync("public", { recursive: true });

const mark = brandMark({ size: 512, title: "LedgerHound" }).replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ');
writeFileSync("public/brand-mark.svg", `${mark}\n`);
writeFileSync("public/favicon.svg", `${FAVICON_SVG}\n`);
writeFileSync(
  "public/logo.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 96" width="420" height="96" role="img" aria-label="LedgerHound">
  <rect width="420" height="96" rx="16" fill="#FAF7F0"/>
  <svg x="24" y="24" width="48" height="48" viewBox="0 0 40 40">${brandMarkInner()}</svg>
  <text x="96" y="47" font-family="ui-sans-serif,system-ui,sans-serif" font-size="27" font-weight="680" fill="#1B1A17" letter-spacing="-0.6">LedgerHound</text>
  <text x="96" y="70" font-family="ui-sans-serif,system-ui,sans-serif" font-size="14" fill="#6E6862">accounts receivable · Elastic Banana</text>
</svg>\n`,
);
writeFileSync("public/architecture.svg", `${architectureDiagram().replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ')}\n`);

const og = `<!doctype html><html><head><meta charset="utf-8"><style>
  @page{margin:0}
  *{box-sizing:border-box}
  body{margin:0;width:1200px;height:630px;background:#FAF7F0;color:#1B1A17;
    font-family:ui-sans-serif,-apple-system,"Segoe UI",Inter,sans-serif;overflow:hidden}
  .wrap{position:relative;height:100%;padding:48px 64px;display:flex;flex-direction:column;justify-content:space-between}
  .top{display:flex;align-items:center;gap:16px}
  .word{font-size:30px;font-weight:680;letter-spacing:-.02em}
  .sub{font-size:15px;color:#6E6862}
  h1{font-family:"Iowan Old Style",Palatino,Georgia,serif;font-size:60px;line-height:1.04;margin:0;letter-spacing:-.03em;max-width:16ch}
  p{margin:16px 0 0;font-size:21px;color:#3D3A34;max-width:36ch;line-height:1.4}
  .strip{display:flex;gap:14px}
  .chip{background:#fff;border:1px solid #E4DED2;border-radius:14px;padding:11px 16px;font-size:15px;color:#3D3A34}
  .band{position:absolute;right:-90px;top:-90px;width:420px;height:420px;border-radius:50%;background:#16402F;opacity:.06}
  .accent{position:absolute;right:72px;bottom:56px;width:14px;height:14px;border-radius:50%;background:#B7791F}
</style></head><body><div class="wrap">
  <div class="top">${brandMark({ size: 52 })}<div><div class="word">LedgerHound</div><div class="sub">an Elastic Banana product</div></div></div>
  <div><h1>You run your business.<br>We'll follow the money.</h1>
    <p>Autonomous accounts receivable for businesses that accept cryptocurrency.</p></div>
  <div class="strip"><div class="chip">Verified payments</div><div class="chip">CoinGecko valuation</div><div class="chip">AI investigations</div><div class="chip">No custody</div></div>
  <div class="band"></div><div class="accent"></div>
</div></body></html>`;

const browser = await puppeteer.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--no-sandbox", "--force-color-profile=srgb", "--hide-scrollbars"],
});
const page = await browser.newPage();
await page.setViewport({ width: 1200, height: 630, deviceScaleFactor: 1 });
await page.setContent(og, { waitUntil: "load" });
await page.screenshot({ path: "public/og.png", type: "png" });
await browser.close();
console.log("wrote public/{favicon,brand-mark,logo,architecture}.svg and public/og.png");
