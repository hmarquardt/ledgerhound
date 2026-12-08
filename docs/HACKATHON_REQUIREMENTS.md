# Hackathon requirements

What the submission must satisfy, what is verified, and what is still unknown.
Primary sources and verification dates: [SOURCE_REGISTRY.md](SOURCE_REGISTRY.md) § 1.

## Event facts (verified 2026-12-08)

| Item | Value |
|---|---|
| Event | Long Tail: a CoinGecko API Hackathon on Solana |
| Hosts | CoinGecko API + Superteam (listed on Superteam Earn) |
| Track entered | **Long Tail: AI Agents with Coingecko Data** |
| Build window | 1–15 December 2026 |
| Winners announced | 22 December 2026 |
| Track prizes | 1st $3,000 USDC + 1yr Lite · 2nd $2,000 USDC + 1yr Lite · 3rd $1,250 USDC + 1yr Lite · 4th & 5th 1yr Analyst |
| API access | Complimentary Analyst key until 31 Dec 2026; claim by 12 Dec via the access form |
| Entry rule | One project per track; a project can win once per track |

Note the prize structure: the plan components are subscriptions applied to the
winner's own CoinGecko account, not cash. 4th and 5th place are plans only.

## What judges are documented to look for

Captured verbatim where possible:

- **Usefulness** — "a real problem for a specific user. Would someone use it next
  week?"
- **CoinGecko data at work** — "the data drives the product, …" (the remainder of
  this criterion was truncated in the retrieved page).

The track description adds: "The best agents are grounded, with every number
traceable to data rather than invented." And the track is explicitly not limited to
trading agents: research, monitoring and reporting agents are equally welcome.

## Documented disqualifiers

- Slides, mock-ups or a concept video without a working build.
- Mentioning CoinGecko without using the API meaningfully.
- A template, starter or Builder Kit recipe with a new skin.
- Leaked API keys.
- Fabricated results.
- The same project entered in several tracks.

## How LedgerHound maps onto that

| Requirement | LedgerHound response | Status |
|---|---|---|
| Working build | Engine, Devnet harness and reconciliation proof run and are tested | Phase 0 done; product surface in Phases 1–3 |
| Real problem, specific user | Solopreneurs and small studios invoicing in USD and accepting crypto | Positioning fixed |
| CoinGecko data drives decisions | Historical SOL/USD samples select the price used to settle a dollar invoice; missing/stale data blocks the decision | Implemented and proven for SOL |
| Every number traceable | Reason codes + signature + slot + block time + price sample per decision | Implemented |
| Not a reskin | Bespoke reconciliation engine, evidence model and product framing | — |
| No leaked keys | Key read from env/secrets only; CI fails on committed key material | Enforced |
| No fabricated results | Raw chain payloads committed; proof regenerated from them | Enforced by construction |

## Actions still required (owner)

These cannot be completed by an agent and are tracked as blockers:

1. **Claim the complimentary Analyst key** through the hackathon access form by
   **12 December** if we want the plan's higher limits beyond the current
   entitlement. (Current work uses the existing authorized Pro-tier entitlement.)
2. **Optional but valuable:** one human step at https://faucet.circle.com
   (Solana **Devnet**, then paste the merchant and customer addresses) to obtain
   genuine Devnet USDC, which upgrades the SPL evidence from the self-issued test
   token to real USDC with no code change.
3. **Submission and publication** require explicit owner approval, including the
   final form fields, repository visibility and any social post.

## Not yet verified

- The complete judging rubric beyond the two captured criteria.
- The exact submission form fields (repository URL, deployed URL, video, team
  details, track selection).
- Whether a public repository is mandatory (assumed, not confirmed; the repository
  is independent and MIT-licensed in anticipation).

These must be resolved from the authoritative submission form in Phase 5, before
anything is submitted.
