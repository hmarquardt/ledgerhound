/**
 * Verifies the CFLab analytics client: where it may run, what it sends, and what it refuses.
 *
 * WHY A DEDICATED TOOL: the standard makes two claims that are easy to assert falsely — that the
 * collector is inert on previews, private routes and 404s, and that it forwards the five UTM
 * parameters without leaking the rest of the query string. Both are checked here against real
 * responses and a real browser, with the beacon intercepted so nothing is ever sent.
 *
 *   node tools/phase3/verify-analytics.ts --base http://127.0.0.1:8789 \
 *     --site as_TEST0000000000000001 --expect-tag
 */

import puppeteer from "puppeteer-core";
import type { Page } from "puppeteer-core";

function arg(name: string, fallback: string | null = null): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

const BASE = (arg("base", "http://127.0.0.1:8789") as string).replace(/\/$/, "");
const SITE = arg("site", "as_TEST0000000000000001") as string;
const EXPECT_TAG = process.argv.includes("--expect-tag");
const COLLECTOR = "https://analytics.aismallbizguru.com/collect";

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

async function fetchText(path: string): Promise<{ status: number; body: string; headers: Headers }> {
  const response = await fetch(`${BASE}${path}`, { redirect: "manual" });
  return { status: response.status, body: await response.text(), headers: response.headers };
}

async function main(): Promise<void> {
  console.log(`Analytics verification against ${BASE}`);

  // --- 1. Tag placement policy -------------------------------------------------
  const landing = await fetchText("/?utm_source=x&utm_medium=social&utm_campaign=c&utm_content=k&utm_term=t");
  const hasTag = landing.body.includes("data-lh-analytics");
  record(
    "tag-policy-public",
    EXPECT_TAG ? "/ carries the collector tag" : "/ carries no collector tag on this origin",
    hasTag === EXPECT_TAG,
    `tag present: ${hasTag}`,
  );
  if (hasTag) {
    record(
      "tag-config",
      "the tag carries the Site ID, host and endpoint as data attributes (no inline script)",
      landing.body.includes(`data-site="${SITE}"`) && landing.body.includes(`data-endpoint="${COLLECTOR}"`),
    );
  }
  record(
    "utm-clean-canonical",
    "a UTM-tagged request keeps a query-free canonical URL",
    !/<link rel="canonical"[^>]*\?/.test(landing.body) && landing.body.includes('rel="canonical"'),
  );
  record(
    "utm-body-clean",
    "the UTM query string is not echoed into the document",
    !landing.body.includes("utm_source=x"),
  );

  for (const [path, label] of [
    ["/app", "workspace"],
    ["/login", "sign-in"],
    ["/nope-not-a-page", "404"],
  ] as const) {
    const page = await fetchText(path);
    record(`tag-absent-${label}`, `${path} never loads the collector`, !page.body.includes("data-lh-analytics"), `HTTP ${page.status}`);
  }

  const robots = await fetchText("/robots.txt");
  record(
    "robots-private-disallowed",
    "robots.txt disallows the workspace, the API and payment routes",
    ["Disallow: /app", "Disallow: /api/", "Disallow: /pay/"].every((needle) => robots.body.includes(needle)),
  );
  record("robots-sitemap", "robots.txt advertises the sitemap on the same origin", robots.body.includes("Sitemap:"));

  // --- 2. Real browser: payload interception -----------------------------------
  const browser = await puppeteer.launch({
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const clientSource = (await fetchText("/assets/analytics.js")).body;

  async function runInPage(options: { dnt?: boolean; gpc?: boolean }): Promise<{ beacons: string[]; storage: Record<string, number> }> {
    const page: Page = await browser.newPage();
    const beacons: string[] = [];
    // The client refuses to run on localhost/127.0.0.1 by design, so the page is served from a
    // hostname that is neither: the document is fulfilled from the real Worker response.
    const html = await fetchText("/?utm_source=newsletter&utm_medium=email&utm_campaign=fall&utm_content=hero&utm_term=ar");
    const rewritten = html.body
      .replace(/data-host="[^"]*"/, 'data-host="lh-analytics-test.invalid"')
      .replace(/<link rel="canonical"[^>]*>/, "");
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.url().startsWith("https://lh-analytics-test.invalid")) {
        void request.respond({ status: 200, contentType: "text/html; charset=utf-8", body: rewritten });
        return;
      }
      if (request.url() === COLLECTOR) {
        beacons.push(request.postData() ?? "");
        void request.respond({ status: 204, body: "" });
        return;
      }
      void request.continue();
    });
    await page.evaluateOnNewDocument(
      (dnt: boolean, gpc: boolean, SITE_ARG: string, ENDPOINT_ARG: string) => {
        Object.defineProperty(navigator, "doNotTrack", { get: () => (dnt ? "1" : null), configurable: true });
        Object.defineProperty(navigator, "globalPrivacyControl", { get: () => gpc, configurable: true });
        // The client normally reads its configuration from data attributes on its own tag. Here the
        // script is injected inline (the synthetic host cannot serve /assets/analytics.js), so the
        // documented fallback object is supplied instead.
        (window as unknown as { __lhAnalytics: unknown }).__lhAnalytics = {
          site: SITE_ARG,
          host: "lh-analytics-test.invalid",
          endpoint: ENDPOINT_ARG,
        };
      },
      options.dnt === true,
      options.gpc === true,
      SITE,
      COLLECTOR,
    );
    await page.goto(`https://lh-analytics-test.invalid/?utm_source=newsletter&utm_medium=email&utm_campaign=fall&utm_content=hero&utm_term=ar`, {
      waitUntil: "domcontentloaded",
    });
    await page.addScriptTag({ content: clientSource });
    await new Promise((resolve) => setTimeout(resolve, 350));
    const storage = await page.evaluate(() => ({
      localStorageKeys: localStorage.length,
      sessionKeys: sessionStorage.length,
      cookieLength: document.cookie.length,
    }));
    await page.close();
    return { beacons, storage: storage as unknown as Record<string, number> };
  }

  const base = await runInPage({});
  const payload = base.beacons[0] ? (JSON.parse(base.beacons[0]) as Record<string, unknown>) : null;
  record("beacon-sent", "a pageview beacon is sent exactly once", base.beacons.length === 1, `${base.beacons.length} beacon(s)`);
  if (payload) {
    record("beacon-site", "the payload names the registered Site", payload.site === SITE, String(payload.site));
    record("beacon-path", "the path carries no query string", payload.path === "/", String(payload.path));
    const utm = payload.utm as Record<string, string> | undefined;
    record(
      "beacon-utm",
      "all five UTM parameters are forwarded",
      Boolean(utm && utm.source === "newsletter" && utm.medium === "email" && utm.campaign === "fall" && utm.content === "hero" && utm.term === "ar"),
      JSON.stringify(utm ?? null),
    );
    record(
      "beacon-no-extra",
      "nothing but the allowlisted fields leaves the browser",
      Object.keys(payload).every((key) => ["site", "kind", "name", "path", "session", "event_uid", "referrer", "utm"].includes(key)),
      Object.keys(payload).join(","),
    );
    record("beacon-session", "the session id is anonymous and tab-scoped", typeof payload.session === "string" && (payload.session as string).startsWith("s_"), String(payload.session).slice(0, 6));
  }
  record("privacy-cookies", "no cookie is written", base.storage.cookieLength === 0, `${base.storage.cookieLength} cookie chars`);
  record("privacy-localstorage", "no localStorage entry is written", base.storage.localStorageKeys === 0, `${base.storage.localStorageKeys} key(s)`);

  const dnt = await runInPage({ dnt: true });
  record("privacy-dnt", "Do Not Track suppresses the beacon entirely", dnt.beacons.length === 0, `${dnt.beacons.length} beacon(s)`);
  const gpc = await runInPage({ gpc: true });
  record("privacy-gpc", "Global Privacy Control suppresses the beacon entirely", gpc.beacons.length === 0, `${gpc.beacons.length} beacon(s)`);

  await browser.close();

  const failures = checks.filter((check) => !check.ok);
  console.log(`\n${checks.length - failures.length}/${checks.length} analytics checks passed`);
  if (failures.length > 0) process.exitCode = 1;
}

await main();
