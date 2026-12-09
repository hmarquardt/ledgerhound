# Hackathon submission requirements — verified

Retrieved 2026-12-09 from the organizer's listing and two independent trackers. The Phase 0 report
noted that parts of the rubric and form were truncated on the public page; this document separates
what was **read** from what is **inferred**, and never fills a gap with a guess.

Sources:

1. Organizer listing — <https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data/>
2. Organizer hackathon page — <https://superteam.fun/earn/hackathon/long-tail/>
3. Tracker with the form fields — <https://earnkit.com/programs/long-tail-coingecko-solana-2026>
4. Tracker with dates and locale notes — <https://hack123.henryht.sh/en/h/coingecko-superteam-long-tail-hackathon-2026>

## Verified

| Item | Value | Source |
|---|---|---|
| Track | "Long Tail: AI Agents with Coingecko Data" (one of four/five tracks) | 1 |
| Deadline | **2026-12-15, 23:59:59 UTC** | 3 (explicit), 4 ("12月15日 23:59（UTC）") |
| Build window | 2026-12-01T00:00:00Z → 2026-12-15T23:59:59Z | 3 |
| Results | 2026-12-22 | 1, 2, 3 |
| Eligibility | individuals and teams worldwide, subject to Superteam Earn terms and CoinGecko regional rules | 3 |
| Existing work | may enter **only** with a new, clearly separate feature built from 1 Dec, described in the README | 3 |
| Track exclusivity | one project, one track; different projects may enter different tracks | 1, 3 |
| Public repository | required: "The public GitHub repo URL" | 3 |
| Demo video | required: "up to 3 minutes (YouTube, Loom or X), viewable by anyone with the link" | 3 |
| Pitch | required: project name + one-line pitch | 3 |
| CoinGecko field | required: how the CoinGecko API is used | 3 |
| Solana field | required: how the project uses Solana | 3 |
| Team handles | required: team members' X handles | 3 |
| Feedback field | optional | 3 |
| CoinGecko must be core | "Coingecko API data must be a core part of the product" | 3 |
| Solana required | "the project must use Solana" | 3 |
| Complimentary key | Analyst plan until 2026-12-31, claimed through the access form (by 12 Dec) | 1 |

## Verbatim judging text that is visible

> "What judges look for — Usefulness: a real problem for a specific user. Would someone use it next
> week? Coingecko data at work: the data drives the product, …"

> "Not considered for prizes — Slides, mock-ups or a concept video without a working build. Projects
> that mention Coingecko but don't use the API in a meaningful way. A template, starter or Builder Kit
> recipe with a new skin and little else. Leaked API keys, fabricated results, or one project entered
> in several tracks."

## Not verified (stated, not assumed)

The organizer's "What judges look for" paragraph is truncated on the public page after "the data
drives the product, …". The remaining criteria — likely covering grounding, technical execution and
presentation — could not be read from any of the four sources. **Nothing in this repository should be
read as claiming knowledge of the hidden criteria.** The project optimises for the three visible
signals: a real user with a real problem, CoinGecko data doing work that the product depends on, and a
working build rather than a mock-up.

## How LedgerHound maps to the verified items

| Requirement | Where it is satisfied |
|---|---|
| Real problem, specific user | freelancers/small studios invoicing in crypto; the nine-scenario Mainnet plan is a receivable workflow, not a demo script |
| CoinGecko drives the product | historical valuation is the only way an invoice denominated in dollars can be settled by a transfer denominated in SOL; the investigator selects the price tool itself, and its captures are persisted with endpoint, timestamps and digest |
| Solana used | payments are verified from RPC transfer facts (not explorer scrapes); mint identity is an address; Solana Pay references drive matching |
| Working build | hosted Worker + D1 at <https://ledgerhound.hmarquardt.workers.dev>, 135 tests, genuine investigations |
| Nothing fabricated | every timeline is a persisted record; scripted traces are labelled `scripted` and none are published |
| No leaked keys | secrets are Worker secrets; `.dev.vars`, `.env`, `.wallets/` are git-ignored and proven so |
| Demo video | **not produced** — deliberately deferred until Mainnet evidence exists (owner decision) |

## Submission checklist (draft, not submitted)

- [ ] Repository URL (public, README describes the CoinGecko core use and the Solana integration)
- [ ] One-line pitch: "LedgerHound — you run your business, we'll follow the money: autonomous accounts receivable for businesses that accept crypto."
- [ ] Demo video ≤ 3 minutes (needs Mainnet evidence first)
- [ ] CoinGecko-use paragraph
- [ ] Solana-use paragraph
- [ ] Team X handles
- [ ] Owner approval to publish and submit
