/**
 * Visual alignment & browser geometry verifier for LedgerHound.
 *
 * Captures full-page screenshots at 390, 768, 1024, 1280 and 1440 CSS pixels and measures
 * exact DOM bounding boxes for:
 *   - `.grid.two` card top-edge alignment, equal row heights, column count, and consistent gaps
 *   - Public demonstration card action-row bottom alignment
 *   - "How to check us" 2x2 balanced grid on desktop (>=768px) and 1-col on mobile (390px)
 *   - Vertical section rhythm (consistent separation, especially above "Three things that never change")
 *   - Architecture SVG connector label bounding boxes vs node rects (zero overlap)
 *   - Zero horizontal page overflow and zero console errors
 *
 * Usage:
 *   node tools/phase4-mainnet/verify-visual-alignment.ts \
 *     --base https://ledgerhound.elasticbanana.com \
 *     --out evidence/phase4-mainnet/visual-alignment/before \
 *     [--assert]
 */

import puppeteer from "puppeteer-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function arg(name: string, fallback: string | null = null): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

const BASE = (arg("base", "https://ledgerhound.elasticbanana.com") as string).replace(/\/$/, "");
const OUT = arg("out", "evidence/phase4-mainnet/visual-alignment/run") as string;
const ASSERT = process.argv.includes("--assert");
const WIDTHS = [390, 768, 1024, 1280, 1440] as const;

interface AssertionResult {
  readonly id: string;
  readonly ok: boolean;
  readonly detail: string;
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--force-color-profile=srgb"],
  });

  const assertions: AssertionResult[] = [];
  const check = (id: string, ok: boolean, detail: string): void => {
    assertions.push({ id, ok, detail });
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${id}  ${detail}`);
  };

  const report: Record<string, unknown> = {
    capturedAt: new Date().toISOString(),
    base: BASE,
    widths: WIDTHS,
    viewports: {},
  };

  for (const width of WIDTHS) {
    const page = await browser.newPage();
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => consoleErrors.push(String(err)));
    await page.setViewport({ width, height: 900, deviceScaleFactor: 2 });

    // --- Homepage (/) ---
    const res = await page.goto(`${BASE}/`, { waitUntil: "networkidle0" });
    await page.evaluate(() => document.fonts?.ready ?? Promise.resolve());
    await new Promise((r) => setTimeout(r, 150));

    const homeMetrics = await page.evaluate(() => {
      const rect = (el: Element | null) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 };
      };

      const demoCards = Array.from(document.querySelectorAll("#demonstrations .grid.two > .card")).map((card) => ({
        card: rect(card),
        marginTop: getComputedStyle(card).marginTop,
        header: rect(card.querySelector(".spread, .card-head")),
        actions: rect(card.querySelector(".actions")),
      }));

      const checkUsSection = document.querySelector('section[aria-labelledby="method"]');
      const checkUsCards = Array.from(checkUsSection?.querySelectorAll(".grid.two > .card") ?? []).map((card) => ({
        card: rect(card),
        marginTop: getComputedStyle(card).marginTop,
      }));

      const sections = Array.from(document.querySelectorAll("main section")).map((sec) => ({
        id: sec.id || sec.getAttribute("aria-labelledby") || sec.className,
        rect: rect(sec),
        h2: rect(sec.querySelector("h2")),
      }));

      // Architecture SVG overlap check: check every connector label <text> against every node <rect>
      const svg = document.querySelector('svg[aria-label*="Solana supplies payment evidence"]');
      const svgCheck = (() => {
        if (!svg) return null;
        const rects = Array.from(svg.querySelectorAll("g > rect")).map((r) => rect(r)!);
        const texts = Array.from(svg.querySelectorAll(":scope > text")).map((t) => ({
          text: (t.textContent ?? "").trim(),
          rect: rect(t)!,
          fontSize: parseFloat(getComputedStyle(t).fontSize),
        }));
        const overlaps: Array<{ label: string; nodeIndex: number; labelRect: unknown; nodeRect: unknown }> = [];
        for (const t of texts) {
          rects.forEach((nr, idx) => {
            const xOverlap = t.rect.left < nr.right + 1 && t.rect.right > nr.left - 1;
            const yOverlap = t.rect.top < nr.bottom + 1 && t.rect.bottom > nr.top - 1;
            if (xOverlap && yOverlap) {
              overlaps.push({ label: t.text, nodeIndex: idx, labelRect: t.rect, nodeRect: nr });
            }
          });
        }
        return { svgRect: rect(svg), nodeCount: rects.length, labelCount: texts.length, overlaps };
      })();

      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        demoCards,
        checkUsCards,
        sections,
        svgCheck,
      };
    });

    await page.screenshot({ path: join(OUT, `home-${width}.png`), fullPage: true });

    // --- /demo page card grids ---
    const demoRes = await page.goto(`${BASE}/demo`, { waitUntil: "networkidle0" });
    await page.evaluate(() => document.fonts?.ready ?? Promise.resolve());
    await new Promise((r) => setTimeout(r, 150));

    const demoPageMetrics = await page.evaluate(() => {
      const rect = (el: Element | null) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 };
      };
      const grids = Array.from(document.querySelectorAll(".grid.two")).map((g, idx) => ({
        idx,
        cards: Array.from(g.querySelectorAll(":scope > .card")).map((card) => ({
          card: rect(card),
          marginTop: getComputedStyle(card).marginTop,
          actions: rect(card.querySelector(".actions, .card-foot")),
        })),
      }));
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        grids,
      };
    });

    await page.screenshot({ path: join(OUT, `demo-${width}.png`), fullPage: true });

    (report.viewports as Record<string, unknown>)[String(width)] = {
      homeStatus: res?.status() ?? 0,
      demoStatus: demoRes?.status() ?? 0,
      consoleErrors,
      homeMetrics,
      demoPageMetrics,
    };

    // --- Geometry assertions ---
    check(`overflow-home@${width}`, homeMetrics.scrollWidth <= homeMetrics.clientWidth + 1, `${homeMetrics.scrollWidth} <= ${homeMetrics.clientWidth}`);
    check(`overflow-demo@${width}`, demoPageMetrics.scrollWidth <= demoPageMetrics.clientWidth + 1, `${demoPageMetrics.scrollWidth} <= ${demoPageMetrics.clientWidth}`);
    check(`console@${width}`, consoleErrors.length === 0, `errors=${consoleErrors.length}`);

    // Demo cards on homepage
    const [dc0, dc1] = homeMetrics.demoCards;
    if (dc0?.card && dc1?.card) {
      if (width >= 768) {
        check(`demo-cards-top@${width}`, Math.abs(dc0.card.top - dc1.card.top) <= 1, `top0=${dc0.card.top} top1=${dc1.card.top} mt1=${dc1.marginTop}`);
        check(`demo-cards-height@${width}`, Math.abs(dc0.card.height - dc1.card.height) <= 1, `h0=${dc0.card.height} h1=${dc1.card.height}`);
        if (dc0.actions && dc1.actions) {
          check(`demo-cards-actions-bottom@${width}`, Math.abs(dc0.actions.bottom - dc1.actions.bottom) <= 2, `actBottom0=${dc0.actions.bottom} actBottom1=${dc1.actions.bottom}`);
        }
      } else {
        check(`demo-cards-stack@${width}`, dc1.card.top > dc0.card.bottom && Math.abs((dc1.card.top - dc0.card.bottom) - 16) <= 4, `gap=${(dc1.card.top - dc0.card.bottom).toFixed(1)}px`);
      }
    }

    // "How to check us" 2x2 on >=768, 1x4 on 390
    const cu = homeMetrics.checkUsCards;
    if (cu.length === 4 && cu.every((c) => c.card)) {
      if (width >= 768) {
        const row1TopDiff = Math.abs(cu[0]!.card!.top - cu[1]!.card!.top);
        const row2TopDiff = Math.abs(cu[2]!.card!.top - cu[3]!.card!.top);
        const row1HeightDiff = Math.abs(cu[0]!.card!.height - cu[1]!.card!.height);
        const row2HeightDiff = Math.abs(cu[2]!.card!.height - cu[3]!.card!.height);
        const isTwoByTwo = row1TopDiff <= 1 && row2TopDiff <= 1 && cu[2]!.card!.top > cu[0]!.card!.bottom + 8;
        check(`check-us-2x2@${width}`, isTwoByTwo && row1HeightDiff <= 1 && row2HeightDiff <= 1, `r1TopDiff=${row1TopDiff} r2TopDiff=${row2TopDiff} r1HDiff=${row1HeightDiff} r2HDiff=${row2HeightDiff} c2Top=${cu[2]!.card!.top} c0Bottom=${cu[0]!.card!.bottom}`);
      } else {
        const gaps = [1, 2, 3].map((i) => Math.round((cu[i]!.card!.top - cu[i - 1]!.card!.bottom) * 10) / 10);
        const consistent = gaps.every((g) => g >= 12 && Math.abs(g - gaps[0]!) <= 2);
        check(`check-us-1col@${width}`, consistent, `mobile gaps=${JSON.stringify(gaps)}`);
      }
    }

    // Vertical separation between #demonstrations and principles section
    const demoSec = homeMetrics.sections.find((s) => s.id === "demonstrations");
    const prinSec = homeMetrics.sections.find((s) => s.id === "principles");
    if (demoSec?.rect && prinSec?.h2) {
      const sep = Math.round((prinSec.h2.top - demoSec.rect.bottom) * 10) / 10;
      check(`rhythm-demo-to-principles@${width}`, sep >= 32, `gap=${sep}px (expected >=32px)`);
    }

    // Architecture SVG overlap check
    if (homeMetrics.svgCheck) {
      check(`arch-svg-no-overlap@${width}`, homeMetrics.svgCheck.overlaps.length === 0, `overlaps=${homeMetrics.svgCheck.overlaps.length}`);
    }

    // /demo page .grid.two alignment
    for (const g of demoPageMetrics.grids) {
      if (g.cards.length === 2 && g.cards[0]?.card && g.cards[1]?.card && width >= 768) {
        const td = Math.abs(g.cards[0].card.top - g.cards[1].card.top);
        const hd = Math.abs(g.cards[0].card.height - g.cards[1].card.height);
        check(`demo-page-grid${g.idx}@${width}`, td <= 1 && hd <= 1, `topDiff=${td} hDiff=${hd} mt1=${g.cards[1].marginTop}`);
      }
    }

    await page.close();
  }

  const failures = assertions.filter((a) => !a.ok);
  report.summary = { total: assertions.length, passed: assertions.length - failures.length, failed: failures.length };
  report.assertions = assertions;
  writeFileSync(join(OUT, "geometry-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n${assertions.length - failures.length}/${assertions.length} geometry assertions passed · written to ${OUT}`);
  await browser.close();
  if (ASSERT && failures.length > 0) process.exitCode = 1;
}

await main();
