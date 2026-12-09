/**
 * The public landing page.
 *
 * Rules this page follows:
 *   - every number is passed in from persisted demonstration state and labelled as such; there
 *     are no invented customers, testimonials, volumes or performance claims;
 *   - it explains the product to someone who has never used a crypto wallet, and says plainly
 *     that LedgerHound never holds or moves funds;
 *   - the CTA is the demonstration, because the demonstration is the argument.
 */

import { architectureDiagram, brandMark } from "./brand.ts";
import { esc } from "./html.ts";
import { layout } from "./layout.ts";

export interface LandingProof {
  readonly payments: number;
  readonly investigations: number;
  readonly marketEvidence: number;
  readonly model: string;
  /** True when the figures come from this deployment's own demonstration database. */
  readonly fromDemoData: boolean;
}

export interface FeaturedInvestigation {
  readonly id: string;
  readonly paymentSummary: string;
  readonly disposition: string;
  readonly model: string;
  readonly turns: number;
  readonly toolCalls: number;
  readonly costUsd: string;
  readonly summary: string;
  readonly usedMarketData: boolean;
}

export function prettyDisposition(disposition: string): string {
  switch (disposition) {
    case "auto_resolved":
      return "reconciled automatically";
    case "awaiting_approval":
      return "needs your approval";
    case "escalated":
      return "escalated to you";
    case "insufficient_evidence":
      return "not enough evidence";
    case "unsupported_asset":
      return "unsupported asset";
    case "no_action":
      return "no action needed";
    default:
      return disposition.replace(/_/g, " ");
  }
}

export function dispositionTone(disposition: string): "ok" | "warn" | "bad" | "info" {
  if (disposition === "auto_resolved" || disposition === "no_action") return "ok";
  if (disposition === "awaiting_approval") return "warn";
  if (disposition === "unsupported_asset") return "bad";
  return "info";
}

export function landingPage(input: {
  readonly merchantName: string;
  readonly network: string;
  readonly admin: boolean;
  readonly proof: LandingProof;
  readonly featured: FeaturedInvestigation | null;
  readonly demoEnabled: boolean;
  readonly originUrl: string;
  readonly analyticsSiteId: string | null;
  /** False on a preview host: the canonical stays production, the page is not indexed. */
  readonly indexable: boolean;
  /** Optional notice banner rendered under the header (e.g., completed Mainnet historical notice). */
  readonly banner?: string;
}): string {
  const proof = input.proof;
  const demoHref = input.demoEnabled ? "/demo" : "/login";
  const proofStrip = `<div class="proof-strip">
    <div class="proof"><div class="v">${proof.payments}</div><div class="k">verified payments</div></div>
    <div class="proof"><div class="v">${proof.investigations}</div><div class="k">model-led investigations</div></div>
    <div class="proof"><div class="v">${proof.marketEvidence}</div><div class="k">market lookups by the agent</div></div>
    <div class="proof"><div class="v">${esc(proof.model.split("/").pop() ?? proof.model)}</div><div class="k">investigator model</div></div>
  </div>
  <p class="note" style="margin-top:10px">${proof.fromDemoData ? "Counted from this deployment's own demonstration database" : "No demonstration data is loaded on this deployment yet"} — not from a customer, a pilot or a projection.</p>`;

  const heroArt = input.featured
    ? `<div class="hero-art">
        <div class="row" style="justify-content:space-between;margin-bottom:12px">
          <span class="eyebrow" style="margin:0">A real investigation</span>
          <span class="pill ${input.featured.usedMarketData ? "warn" : "info"}">${input.featured.usedMarketData ? "asked CoinGecko" : "on-chain only"}</span>
        </div>
        <p style="font-weight:640;margin:0 0 6px">${esc(input.featured.paymentSummary)}</p>
        <p style="font-size:14.5px;color:var(--ink-soft);margin:0 0 14px">${esc(input.featured.summary.slice(0, 260))}${input.featured.summary.length > 260 ? "…" : ""}</p>
        <div class="kv" style="font-size:13px">
          <dt>Investigator</dt><dd>${esc(input.featured.model)}</dd>
          <dt>Work</dt><dd>${input.featured.turns} turns · ${input.featured.toolCalls} tool calls · ${esc(input.featured.costUsd)}</dd>
          <dt>Outcome</dt><dd><span class="pill ${dispositionTone(input.featured.disposition)}">${esc(prettyDisposition(input.featured.disposition))}</span></dd>
        </div>
        <div style="margin-top:14px"><a class="btn secondary small" href="/demo/investigations/${encodeURIComponent(input.featured.id)}">Follow the timeline →</a></div>
      </div>`
    : `<div class="hero-art"><div class="eyebrow">No demonstration data yet</div><p class="note" style="margin:0">This deployment has no investigations to show yet.</p></div>`;

  return layout({
    title: "You run your business. We'll follow the money.",
    merchantName: input.merchantName,
    network: input.network,
    mode: "public",
    admin: input.admin,
    active: "/",
    banner: input.banner,
    // The landing page is the one page a crawler should see: canonical, indexable, instrumented.
    originUrl: input.originUrl,
    pathname: "/",
    indexable: input.indexable,
    emitCanonical: true,
    analyticsSiteId: input.analyticsSiteId,
    body: `<section class="hero"><div class="inner">
  <div>
    <p class="eyebrow">Accounts receivable · autonomous investigation</p>
    <h1>You run your business.<br>We'll follow the money.</h1>
    <p class="lede">Accept cryptocurrency without becoming a cryptocurrency expert. LedgerHound verifies payments, reconciles invoices and investigates anything that doesn't add up.</p>
    <div class="actions">
      <a class="btn" href="${demoHref}">Explore the demonstration</a>
      <a class="btn secondary" href="${input.demoEnabled ? "/demo#investigations" : "/#how"}">See how LedgerHound investigates</a>
    </div>
    <p class="fineprint">Runs on Solana. Market data from CoinGecko. No custody, no signing keys, no trading.</p>
  </div>
  ${heroArt}
</div></section>

<section aria-labelledby="principles">
  <h2 id="principles" style="margin-top:10px">Three things that never change</h2>
  <div class="principles">
    <div class="principle"><div class="n">1</div><h3>Your funds go straight to your wallet</h3><p>Customers pay your address directly. LedgerHound watches and explains; it cannot hold, move or withdraw a single cent.</p></div>
    <div class="principle"><div class="n">2</div><h3>Every reconciliation is backed by evidence</h3><p>Each payment is verified against the chain, and each dollar figure comes from recorded market data with its timestamp. If the evidence is not there, the payment stays unresolved.</p></div>
    <div class="principle"><div class="n">3</div><h3>AI investigates. Software does the arithmetic.</h3><p>An investigator reads the evidence and recommends. A deterministic engine computes every amount and enforces the rules. A person approves anything that moves money.</p></div>
  </div>
</section>

<section id="how" aria-labelledby="how-title">
  <h2 id="how-title">What happens when a customer pays you</h2>
  <p class="lede" style="margin-bottom:22px">A freelancer finishes a project and invoices a client for $1,250.75. The client pays in crypto and writes something unhelpful in the memo field.</p>
  <div class="steps">
    <div class="step"><div class="n">01</div><h3>The payment arrives</h3><p>LedgerHound sees an incoming transfer to the business wallet and verifies it against the blockchain — not against a screenshot or an email.</p></div>
    <div class="step"><div class="n">02</div><h3>It is valued at the right moment</h3><p>The dollar value is calculated from historical market data at the time of payment, and the price, source and timestamp are stored with it.</p></div>
    <div class="step"><div class="n">03</div><h3>The invoice is matched</h3><p>If the payment carries the invoice's reference it reconciles automatically. If it does not, LedgerHound refuses to guess.</p></div>
    <div class="step"><div class="n">04</div><h3>The investigator explains</h3><p>An autonomous investigator gathers the evidence, weighs the plausible invoices and recommends an action — with the references to prove it.</p></div>
    <div class="step"><div class="n">05</div><h3>You decide</h3><p>Anything that moves money waits for you. One button, one sentence of rationale, and an auditable record of who approved what.</p></div>
  </div>
</section>

<section aria-labelledby="roles">
  <h2 id="roles">Who does what, and why it is split that way</h2>
  <div class="roles">
    <div class="role"><h3><span class="dot"></span>Solana</h3><p>Provides the payment evidence: who sent what, to which address, in which token, at which moment. Anyone can check it independently.</p></div>
    <div class="role amber"><h3><span class="dot"></span>CoinGecko</h3><p>Provides historical market prices so a crypto amount can be turned into the dollars your invoice is denominated in — and, when a valuation looks wrong, the market depth and volume that explain why.</p></div>
    <div class="role"><h3><span class="dot"></span>Autonomous investigator</h3><p>Gathers the evidence, notices what does not fit, and writes down what it found, what it could not establish and what it recommends.</p></div>
    <div class="role ink"><h3><span class="dot"></span>Deterministic accounting</h3><p>Does the arithmetic in integer cents, enforces the policy and refuses anything the rules do not permit. It does not have opinions.</p></div>
  </div>
  <div class="hero-art" style="margin-top:18px">${architectureDiagram()}</div>
</section>

<section aria-labelledby="evidence">
  <h2 id="evidence">What this deployment has actually done</h2>
  ${proofStrip}
</section>

<section class="cta-band">
  <h2>Look at a real investigation, not a screenshot of one</h2>
  <p>Every timeline in the demonstration is a persisted record: the model that ran, the tools it chose, the evidence it gathered, what it concluded and what a human decided. If a step is not in the record, it is not on the page.</p>
  <div class="actions">
    <a class="btn" href="${demoHref}">Explore the demonstration</a>
    <a class="btn" style="background:transparent;border-color:#7FA593;color:#fff" href="https://elasticbanana.com">About Elastic Banana</a>
  </div>
</section>

<section aria-labelledby="method" style="margin-top:44px">
  <h2 id="method">How to check us</h2>
  <div class="grid two">
    <div class="card"><h3 style="margin-top:0">Read the evidence</h3><p class="note">Every payment links to an independent Solana explorer. Every market figure carries the endpoint, the timestamp and a digest of the recorded payload.</p><p class="note" style="margin:0"><a href="/demo#evidence">Demonstration evidence →</a></p></div>
    <div class="card"><h3 style="margin-top:0">Read the code and the method</h3><p class="note">The engine, the investigator, the policy gate and the tests are public. The Phase 3 report states what is deployed, what is verified and what is still blocked.</p><p class="note" style="margin:0"><a href="https://github.com/hmarquardt/ledgerhound">github.com/hmarquardt/ledgerhound →</a></p></div>
    <div class="card"><h3 style="margin-top:0">What LedgerHound will not do</h3><p class="note" style="margin:0">It will not hold or move funds, guess which invoice an anonymous payment belongs to, settle an asset your policy does not accept, or apply an allocation without a human approval.</p></div>
    <div class="card"><h3 style="margin-top:0">What it is running on</h3><p class="note" style="margin:0">Solana ${esc(input.network)} for payment evidence, CoinGecko for historical valuation, and ${esc(proof.model)} as the investigator — chosen by measured evaluation rather than reputation.</p></div>
  </div>
  <p class="note" style="margin-top:18px">Built for the CoinGecko × Superteam Solana “Long Tail” hackathon, AI Agents track. ${input.network === "mainnet-beta" ? "This is a completed historical Solana Mainnet demonstration using genuine Circle USDC and native SOL (payment requests disabled; read-only)." : "Demonstration figures are Devnet reference valuations of assets with no monetary value."}</p>
</section>`,
  });
}

export { brandMark };
