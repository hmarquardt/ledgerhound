/**
 * The release verifier: read-only checks against a deployed Worker.
 *
 * WHY THIS EXISTS NEXT TO THE CANONICAL VALIDATOR: the Elastic Banana validator
 * (`tools/web_standard_check.py check-live`) is the authority, but it needs Python and Playwright,
 * and CI must be able to fail a release on the same evidence. This script re-checks the machine
 * -checkable subset in Node and exits non-zero on any failure. The canonical tool is still run for
 * the release record, and both outputs are committed.
 *
 *   node tools/phase3/verify-release.ts --base https://ledgerhound.hmarquardt.workers.dev \
 *     --expected-commit <sha> [--expect-analytics]
 */

import { writeFileSync } from "node:fs";

function arg(name: string, fallback: string | null = null): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

const BASE = (arg("base", "https://ledgerhound.hmarquardt.workers.dev") as string).replace(/\/$/, "");
const EXPECTED_COMMIT = arg("expected-commit");
const EXPECT_ANALYTICS = process.argv.includes("--expect-analytics");
// A workers.dev host is a preview: it must keep the production canonical but must never be
// indexed (WPS-09). The verifier has to know which kind of origin it is looking at, otherwise the
// correct behaviour reads as a failure.
const IS_PREVIEW = process.argv.includes("--preview");
/** How long a new Worker version may take to be served by every Cloudflare edge. */
const COMMIT_PROPAGATION_MS = 90_000;
const OUT = arg("out");

interface Check {
  id: string;
  claim: string;
  ok: boolean;
  detail: string;
}

const checks: Check[] = [];
function record(id: string, claim: string, ok: boolean, detail = ""): void {
  checks.push({ id, claim, ok, detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${id}  ${claim}${ok || !detail ? "" : ` — ${detail}`}`);
}

async function page(path: string): Promise<{ status: number; body: string; headers: Headers }> {
  const response = await fetch(`${BASE}${path}`, { redirect: "manual", headers: { "cache-control": "no-cache" } });
  return { status: response.status, body: await response.text(), headers: response.headers };
}

/** Width and height straight from the file header: no image library needed. */
function imageSize(bytes: Uint8Array): { width: number; height: number; kind: string } | null {
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20), kind: "png" };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      const marker = bytes[offset + 1] as number;
      const length = ((bytes[offset + 2] as number) << 8) | (bytes[offset + 3] as number);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = ((bytes[offset + 5] as number) << 8) | (bytes[offset + 6] as number);
        const width = ((bytes[offset + 7] as number) << 8) | (bytes[offset + 8] as number);
        return { width, height, kind: "jpeg" };
      }
      offset += 2 + length;
    }
  }
  return null;
}

async function main(): Promise<void> {
  console.log(`Verifying ${BASE}`);

  // --- WPS-26: exact revision -------------------------------------------------
  const version = await page("/version.json");
  let versionBody: Record<string, unknown> = {};
  try {
    versionBody = JSON.parse(version.body) as Record<string, unknown>;
  } catch {
    versionBody = {};
  }
  record("version-json", "/version.json is served", version.status === 200, `HTTP ${version.status}`);
  if (EXPECTED_COMMIT) {
    // A Cloudflare Worker version propagates to every edge over a few seconds, so two consecutive
    // requests can be answered by different versions. Asking once turns normal rollout into a
    // release failure — the first three production runs proved that. Retry the *commit* assertion
    // for a bounded window; it must still match before the run can pass.
    const deadline = Date.now() + COMMIT_PROPAGATION_MS;
    let servedCommit = String(versionBody.commit ?? "");
    let attempts = 1;
    while (servedCommit !== EXPECTED_COMMIT && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const retry = await page("/version.json");
      try {
        servedCommit = String((JSON.parse(retry.body) as Record<string, unknown>).commit ?? "");
      } catch {
        servedCommit = "";
      }
      attempts += 1;
    }
    record(
      "version-commit",
      "the deployed commit matches the expected commit",
      servedCommit === EXPECTED_COMMIT,
      `${servedCommit || "<no commit>"} vs ${EXPECTED_COMMIT} after ${attempts} attempt(s)`,
    );
  } else {
    record("version-commit", "the deployment reports a commit", typeof versionBody.commit === "string" && versionBody.commit !== "unknown", String(versionBody.commit));
  }

  // --- public documents -------------------------------------------------------
  for (const path of ["/", "/demo"]) {
    const doc = await page(path);
    record(`status${path}`, `${path} returns 200`, doc.status === 200, `HTTP ${doc.status}`);
    record(`favicon${path}`, `${path} carries a percent-encoded inline SVG favicon`, /href="data:image\/svg\+xml,[^"]*"/.test(doc.body) && !/href="data:image\/svg\+xml,[^"]*[<>]"/.test(doc.body));
    record(`canonical${path}`, `${path} declares an absolute https canonical`, /<link rel="canonical" href="https:\/\/[^"]+">/.test(doc.body) && !/rel="canonical"[^>]*\?/.test(doc.body));
    for (const tag of ["og:type", "og:site_name", "og:title", "og:description", "og:url", "og:image", "og:image:width", "og:image:height", "og:image:alt"]) {
      record(`og${path}${tag}`, `${path} emits ${tag}`, doc.body.includes(`property="${tag}"`));
    }
    for (const tag of ["twitter:card", "twitter:title", "twitter:description", "twitter:image", "twitter:image:alt"]) {
      record(`x${path}${tag}`, `${path} emits ${tag}`, doc.body.includes(`name="${tag}"`));
    }
    record(
      `robots-meta${path}`,
      `${path} declares ${IS_PREVIEW ? "noindex (preview host)" : "an index directive"}`,
      IS_PREVIEW ? /<meta name="robots" content="noindex/.test(doc.body) : /<meta name="robots" content="index/.test(doc.body),
    );
    record(
      `xrobots${path}`,
      `${path} ${IS_PREVIEW ? "sends" : "does not send"} X-Robots-Tag: noindex`,
      (doc.headers.get("x-robots-tag") ?? "").includes("noindex") === IS_PREVIEW,
    );
    record(`analytics${path}`, `${path} collector policy matches this origin`, doc.body.includes("data-lh-analytics") === EXPECT_ANALYTICS);
  }

  // --- social card ------------------------------------------------------------
  const landing = await page("/");
  const ogImage = /property="og:image" content="(https:\/\/[^"]+)"/.exec(landing.body)?.[1] ?? "";
  record("og-image-absolute", "og:image is an absolute https URL", ogImage.startsWith("https://"), ogImage);
  if (ogImage.startsWith("https://")) {
    const response = await fetch(ogImage);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const size = imageSize(bytes);
    record("og-image-status", "the social card returns 200 image/*", response.status === 200 && (response.headers.get("content-type") ?? "").startsWith("image/"), `${response.status} ${response.headers.get("content-type") ?? ""}`);
    record("og-image-size", "the social card is exactly 1200x630 raster", size !== null && size.width === 1200 && size.height === 630, JSON.stringify(size));
    record("og-image-http", "the card URL is on the same origin as og:url", ogImage.startsWith(new URL(landing.body.match(/property="og:url" content="([^"]+)"/)?.[1] ?? BASE).origin));
  }

  // --- crawler files ----------------------------------------------------------
  const robots = await page("/robots.txt");
  record("robots-status", "/robots.txt is served", robots.status === 200, `HTTP ${robots.status}`);
  record("robots-sitemap", "robots.txt advertises the sitemap", robots.body.includes("/sitemap.xml"));
  record("robots-private", "robots.txt disallows private surfaces", ["Disallow: /app", "Disallow: /api/", "Disallow: /pay/"].every((needle) => robots.body.includes(needle)));
  const sitemap = await page("/sitemap.xml");
  record("sitemap-status", "/sitemap.xml is valid XML", sitemap.status === 200 && sitemap.body.includes("<urlset"));
  record("sitemap-public-only", "the sitemap lists no private route", !/\/(app|api|login|pay)\//.test(sitemap.body));

  // --- 404 --------------------------------------------------------------------
  const missing = await page("/__release-check-missing__");
  record("404-status", "an unknown route returns 404", missing.status === 404, `HTTP ${missing.status}`);
  record("404-noindex", "the 404 is noindex", (missing.headers.get("x-robots-tag") ?? "").includes("noindex") && /name="robots" content="noindex/.test(missing.body));
  record("404-branded", "the 404 is branded and navigable", missing.body.includes("LedgerHound") && missing.body.includes('href="/demo"'));
  record("404-no-canonical", "the 404 omits a canonical link", !missing.body.includes('rel="canonical"'));
  record("404-no-analytics", "the 404 loads no collector", !missing.body.includes("data-lh-analytics"));

  // --- security headers -------------------------------------------------------
  for (const [path, expectNoindex] of [["/", false], ["/app", true], ["/api/health", true]] as const) {
    const doc = await fetch(`${BASE}${path}`, { redirect: "manual" });
    const header = (name: string): string => doc.headers.get(name) ?? "";
    record(`hdr-csp${path}`, `${path} sets a CSP without unsafe-eval`, header("content-security-policy").includes("default-src") && !header("content-security-policy").includes("unsafe-eval"));
    record(`hdr-nosniff${path}`, `${path} sets nosniff`, header("x-content-type-options") === "nosniff");
    record(`hdr-frame${path}`, `${path} refuses framing`, header("x-frame-options") === "DENY" && header("content-security-policy").includes("frame-ancestors 'none'"));
    record(`hdr-referrer${path}`, `${path} sets a referrer policy`, header("referrer-policy").length > 0);
    record(`hdr-permissions${path}`, `${path} sets a permissions policy`, header("permissions-policy").includes("camera=()"));
    record(`hdr-hsts${path}`, `${path} sets HSTS`, header("strict-transport-security").includes("max-age="));
    const shouldNoindex = path === "/" ? IS_PREVIEW : expectNoindex;
    record(`hdr-noindex${path}`, `${path} ${shouldNoindex ? "is" : "is not"} noindex`, header("x-robots-tag").includes("noindex") === shouldNoindex);
  }

  // --- access control ---------------------------------------------------------
  for (const [method, path] of [["GET", "/app"], ["GET", "/api/status"], ["POST", "/api/ingest"], ["POST", "/api/investigations/run"], ["POST", "/app/invoices"]] as const) {
    const response = await fetch(`${BASE}${path}`, { method, headers: { "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined, redirect: "manual" });
    record(`unauth-${method}-${path}`, `${method} ${path} refuses an unauthenticated request`, [401, 403].includes(response.status), `HTTP ${response.status}`);
  }

  const failures = checks.filter((check) => !check.ok);
  console.log(`\n${checks.length - failures.length}/${checks.length} release checks passed`);
  if (OUT) {
    writeFileSync(OUT, `${JSON.stringify({ base: BASE, generatedAt: new Date().toISOString(), checked: checks.length, failures, checks }, null, 2)}\n`);
  }
  if (failures.length > 0) process.exitCode = 1;
}

await main();
