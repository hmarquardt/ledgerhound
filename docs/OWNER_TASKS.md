# Owner-assisted tasks

Work an agent cannot complete on its own. Each item states exactly what is blocked,
the minimum action, and what it unblocks.

---

## O-1 — Genuine Devnet USDC (optional, ~2 minutes)

**Why it needs a human.** The Circle faucet is reCAPTCHA-protected, and the Devnet
USDC mint's authority is a 2-of-3 Circle-controlled SPL multisig. There is no
programmatic path, and it is deliberately not being attacked.

**Steps.**

1. Open <https://faucet.circle.com>.
2. Select **Solana** and the **Devnet** network.
3. Paste each address below, one at a time, and request USDC (20 per request):
   - Merchant: `2M7jpeCj4jhuZBfoycTy1zda5BAKK463KSApGYbJpY3t`
   - Customer A: `9AzthZNHXX6uw4EEDx7B4JCaDQUZ3FibPDjnHHm7doWZ`
4. Tell the agent it is done (or run the payment step yourself).

**What it unblocks.** The SPL scenarios can be re-run against the genuine mint
`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (6 decimals), replacing the
self-issued test token in the demo. No code change is needed — the mint is
configuration.

**Current status:** blocked; the demo uses a self-issued 6-decimal Devnet token,
labelled `test-usd` everywhere and never described as USDC.

---

## O-2 — Cloudflare deployment permissions

**Why it needs a human.** The API token at `~/.config/elasticbanana/cloudflare.env`
is active but has no visibility of D1 and no account membership listing
(`GET /accounts` returns an empty list; `GET /accounts/<id>/d1/database` returns
Cloudflare error `10000`). Worker deployment and D1 creation therefore cannot be
performed with the current credential.

**Minimum action.** Either issue a token with these account-scoped permissions, or
run the deploy steps manually:

- Workers Scripts: Edit
- D1: Edit
- Account Settings: Read (for `wrangler whoami`)

Manual equivalent:

```bash
npx wrangler d1 create ledgerhound
# paste the returned database_id into wrangler.jsonc
npx wrangler d1 migrations apply ledgerhound --remote
npx wrangler secret put ADMIN_TOKEN          # choose a strong random value
npx wrangler secret put COINGECKO_API_KEY    # existing authorized entitlement
npx wrangler deploy
```

**What it unblocks.** A hosted preview at `ledgerhound.<subdomain>.workers.dev` and
later `ledgerhound.elasticbanana.com`. Everything else (engine, schema, pipeline,
agent boundary, UI, tests, and a full local Worker preview) is complete and verified
without it.

**Current status:** blocked on credentials; local `wrangler dev` preview is used
instead, and deployment configuration is committed and validated with
`wrangler deploy --dry-run`.

---

## O-3 — Production release and submission

**Why it needs a human.** Explicitly reserved for owner approval: DNS/custom domain,
making the repository the canonical public link, hackathon submission, and any social
post.

**Current status:** pending; nothing has been submitted or published beyond the
repository that already existed.

---

## O-4 — Hackathon submission fields (information gathering)

**Why it needs a human.** The submission form requires entering the flow; the public
listing truncates the judging rubric and does not enumerate the fields.

**Minimum action.** Record the field list and the full judging criteria in
`docs/HACKATHON_REQUIREMENTS.md` before 14 December.

**Current status:** open; does not block engineering.
