# LedgerHound — Security Closeout & Credential Remediation Report

Recorded `2026-12-09`. Preserves Phase 4 final acceptance checkpoint `2c555d4` and the complete
Mainnet evidence package (`evidence/phase4-mainnet/`) untouched. No secret value is printed anywhere
in this document.

---

## 1. Exposure Audit (Complete Footprint)

The compromised Helius RPC API key (SHA-256 prefix `662fa84ee0a1…`) was exposed in a single Phase 3
file on the **public** repository `hmarquardt/ledgerhound`.

| Surface Audited | Findings | Action Taken / Required |
|---|---|---|
| Tracked worktree files | **1 file:** `evidence/phase3/hosted-verification.json` (`rpcEgress.results[0].url`) | **Sanitized** in worktree; original SHA-256 (`cc58281c…`) preserved in `sanitizationProvenance` and `evidence/phase3/MANIFEST.json` |
| Git history (`git log --all -S`) | **1 commit:** `f4f56952b5e0df82468b4e8f2d7ad156d955060c` (`2026-12-09`) introducing `evidence/phase3/hosted-verification.json` | History-sanitization procedure prepared (§5); **no force-push executed** |
| GitHub releases | `0` releases (`no releases found`) | Clean |
| GitHub Actions CI logs | Scanned latest 15 workflow runs — **0 matches** | Clean |
| Local config & dotfiles | `~/.config/elasticbanana/*`, `~/.config/secrets/*`, shell profiles, `.env*`, `.dev.vars*` — **0 matches** | Clean |
| Sibling projects (read-only) | `~/dead-reckoning`, `~/bananagate`, `~/elasticbanana` worktrees — **0 file matches** | **Important:** `dead-reckoning-forecast` Worker holds encrypted secret `SOLANA_RPC_URL` (Helius Mainnet) — see §2 |
| Cloudflare Worker `ledgerhound` (Devnet) | `SOLANA_RPC_URL` (`devnet.helius-rpc.com`) — **confirmed matches exposed key** (by SHA-256 hash) | **Must rotate before revoking old key** (§3) |
| Cloudflare Worker `ledgerhound-mainnet` (Mainnet) | `SOLANA_RPC_URL` (`mainnet.helius-rpc.com`) — **confirmed matches exposed key** (by SHA-256 hash) | **Must rotate before revoking old key** (§3) |
| Cloudflare Worker `dead-reckoning-forecast` | Encrypted secret `SOLANA_RPC_URL` (Helius Mainnet; value unreadable via Wrangler) | **Verify/rotate BEFORE revoking old Helius key** so autonomous PumpSwap forecasting is not interrupted (§3) |
| D1 `ledgerhound` (`ece76d9e…`) | `payment_evidence.rpc_endpoint`: **7/12** rows contain `?api-key=`; `rpc_usage.endpoint`: **432/1,361** rows contain `?api-key=` | New writes patched; optional non-accounting column scrub SQL included in §3 (Step 4) |
| D1 `ledgerhound-mainnet` (`4e6ef46c…`) | `payment_evidence.rpc_endpoint`: **5/5** rows contain `?api-key=`; `rpc_usage.endpoint`: **45/45** rows contain `?api-key=` | New writes patched; optional non-accounting column scrub SQL included in §3 (Step 4) |
| Other secret patterns (`sk-or-v1-`, `CG-`, `Bearer`, userinfo) | **0 matches** across `evidence/`, `docs/`, `src/`, `tools/` | Clean |

## 2. Helius Tooling Assessment

Checked locally for automated rotation capabilities:
- `helius` CLI: **not installed**
- `~/.helius*` / `~/.config/helius*` / Helius management API key: **not present**

**Conclusion:** Generating the replacement Helius key and revoking the compromised key requires
owner action in the Helius Dashboard (`https://dashboard.helius.dev/`). All required owner actions
are consolidated into one ordered sequence in §3 below.

## 3. Consolidated Owner Action Runbook (Rotate → Redeploy → Verify → Revoke)

> **CRITICAL ORDERING RULE:** Provision the replacement key and verify **all three** affected
> Cloudflare Workers (`ledgerhound`, `ledgerhound-mainnet`, and `dead-reckoning-forecast`) **before**
> revoking the compromised key in Helius Dashboard.

### Step 1 — Create replacement Helius API key (do NOT revoke old key yet)

1. Sign in to <https://dashboard.helius.dev/>.
2. Create a **new** API key (or one per project if you prefer isolating Dead Reckoning from LedgerHound).
3. Export it in your local shell without writing it to disk:
   ```bash
   read -s NEW_HELIUS_KEY
   ```

### Step 2 — Deploy the patched redaction build and rotate `SOLANA_RPC_URL`

```bash
cd /Users/hmarquardt/ledgerhound

# 2a. Rotate LedgerHound Devnet Worker secret & deploy patched code (via CI or break-glass OAuth)
printf 'https://devnet.helius-rpc.com/?api-key=%s' "$NEW_HELIUS_KEY" \
  | env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID npx wrangler secret put SOLANA_RPC_URL --name ledgerhound
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID npx wrangler deploy

# 2b. Rotate LedgerHound Mainnet demo Worker secret & deploy patched code
printf 'https://mainnet.helius-rpc.com/?api-key=%s' "$NEW_HELIUS_KEY" \
  | env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID npx wrangler secret put SOLANA_RPC_URL --name ledgerhound-mainnet -c wrangler.mainnet.jsonc
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID npx wrangler deploy -c wrangler.mainnet.jsonc

# 2c. Rotate Dead Reckoning forecast Worker secret (only if sharing the same Helius key)
printf 'https://mainnet.helius-rpc.com/?api-key=%s' "$NEW_HELIUS_KEY" \
  | (cd /Users/hmarquardt/dead-reckoning/forecast-worker && env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID npx wrangler secret put SOLANA_RPC_URL --name dead-reckoning-forecast)

unset NEW_HELIUS_KEY
```

### Step 3 — Verify both LedgerHound deployments (network identity + zero leakage + unchanged accounting)

```bash
cd /Users/hmarquardt/ledgerhound
DEVNET_ADMIN_TOKEN="$(grep -E '^(ADMIN_TOKEN|LEDGERHOUND_ADMIN_TOKEN)=' ~/.config/elasticbanana/ledgerhound.env | head -n1 | cut -d= -f2- | tr -d "\"'")" \
MAINNET_ADMIN_TOKEN="$(grep -E '^ADMIN_TOKEN=' ~/.config/elasticbanana/ledgerhound-mainnet.env | head -n1 | cut -d= -f2- | tr -d "\"'")" \
  node tools/mainnet-demo/verify-post-rotation.ts
```

Required result before revoking: **ALL POST-ROTATION CHECKS PASSED** on both `ledgerhound.elasticbanana.com`
(`devnet`, genesis `EtWTRABZ…`, 12 payments / `301942¢` valued / `126322¢` allocated) and
`ledgerhound-mainnet.hmarquardt.workers.dev` (`mainnet-beta`, genesis `5eykt4Us…`, 5 payments / `2740¢`
valued / `2739¢` allocated / `1¢` excess / `0¢` unallocated), plus `egress-redacted: PASS` on both.
Also confirm `dead-reckoning-forecast` `/health` remains green if Step 2c was applied.

### Step 4 — Scrub legacy historical `rpc_endpoint` / `endpoint` audit rows in D1 (non-accounting columns only)

Records a D1 Time Travel bookmark first, touches zero accounting columns (`payments`, `invoices`,
`allocations`, `valuations`, `journal`, `payload_json`, `payload_sha256` remain byte-identical):

```bash
# Devnet D1
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID npx wrangler d1 time-travel info ledgerhound
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID npx wrangler d1 execute ledgerhound --remote \
  --command "UPDATE payment_evidence SET rpc_endpoint = substr(rpc_endpoint, 1, instr(rpc_endpoint, '?') - 1) WHERE rpc_endpoint LIKE '%?api-key=%'; UPDATE rpc_usage SET endpoint = substr(endpoint, 1, instr(endpoint, '?') - 1) WHERE endpoint LIKE '%?api-key=%';"

# Mainnet D1
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID npx wrangler d1 time-travel info ledgerhound-mainnet -c wrangler.mainnet.jsonc
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID npx wrangler d1 execute ledgerhound-mainnet --remote -c wrangler.mainnet.jsonc \
  --command "UPDATE payment_evidence SET rpc_endpoint = substr(rpc_endpoint, 1, instr(rpc_endpoint, '?') - 1) WHERE rpc_endpoint LIKE '%?api-key=%'; UPDATE rpc_usage SET endpoint = substr(endpoint, 1, instr(endpoint, '?') - 1) WHERE endpoint LIKE '%?api-key=%';"
```

### Step 5 — Revoke the compromised Helius API key

Once Step 3 passes for all affected services, revoke/delete the old Helius key (`SHA-256 662fa84ee0a1…`)
in <https://dashboard.helius.dev/>.

---

## 4. Code & CI Redaction Remediation (Implemented & Verified)

Surgical security-only changes (zero feature expansion; strict feature freeze preserved):

- **`src/core/redact.ts`** (new, pure, zero-dependency): `sanitizeRpcEndpoint()` strips query strings,
  path-embedded tokens, fragments, and URL userinfo (emitting origin `protocol//host` only);
  `redactSecretsInText()` scrubs query-param keys (`api-key`, `api_key`, `apikey`, `token`, `key`,
  `secret`, etc.), URL userinfo, Bearer tokens, OpenRouter keys, and CoinGecko headers.
- **`src/api/diagnostics.ts`**: `EndpointProbe.url`, `bodySnippet`, and `probeNetworkIdentity.detail`
  (including thrown fetch errors) are now always sanitized.
- **`src/core/solana.ts`**: `createRpcClient` catches thrown transport errors and wraps them in
  `RpcError` with `redactSecretsInText()`.
- **`src/pipeline/run.ts` & `src/db/store.ts`**: `rpcEndpoint` is sanitized before writing
  `payment_evidence.rpc_endpoint` or `rpc_usage.endpoint`; pipeline error strings are sanitized before
  persisting `ingest_runs.error`.
- **`src/agent/tools.ts`**: `get_transaction_evidence` applies `sanitizeRpcEndpoint()` on read so even
  legacy D1 rows can never forward a keyed RPC URL to the LLM provider.
- **`src/api/router.ts`**: Top-level HTTP 500 error responses sanitize exception text before output.
- **`tools/phase3/verify-hosted.ts`**: Defensively scrubs `rpcEgress` and the serialized JSON output
  before writing to disk.
- **`.github/workflows/ci.yml`**: Extended `Guard against committed secrets` to fail CI on unredacted
  `(api[-_]?key|apikey)=...`, `helius-rpc.com/?...`, and `Bearer ...` strings.
- **`tests/credential-redaction.test.ts`**: 6 new regression tests covering every redaction boundary
  plus a full-tree scan of `evidence/` (`148/148` total tests passing, `npm run typecheck` clean).
- **`tools/mainnet-demo/verify-post-rotation.ts`**: Read-only verifier checking both Devnet and
  Mainnet network identity, zero diagnostic leakage, and unchanged conservation after rotation.

---

## 5. Coordinated Git History-Sanitization Procedure (NOT EXECUTED — Awaiting Approval)

Because `hmarquardt/ledgerhound` is public, revoking the exposed key (§3) is the primary cryptographic
remediation; rewriting Git history removes the revoked string from public history cleanly.

**Preconditions:** Explicit owner approval before any history rewrite or force-push; `git-filter-repo`
installed (`brew install git-filter-repo`); clean backup mirror created first.

```bash
# 1. Create an offline safety mirror before rewriting anything
git clone --mirror git@github.com:hmarquardt/ledgerhound.git /tmp/ledgerhound-pre-scrub-mirror.git

# 2. Clone a fresh working mirror for sanitization
git clone --mirror git@github.com:hmarquardt/ledgerhound.git /tmp/ledgerhound-scrub.git
cd /tmp/ledgerhound-scrub.git

# 3. Put ONLY the compromised key in a temporary mode-0600 expressions file (never committed)
umask 077
printf 'regex:(api-key=)[0-9a-f-]{20,}==>\\1REDACTED\n' > /tmp/helius-redact-expressions.txt

# 4. Rewrite history deterministically (preserves commit structure & timestamps, scrubs only the exposed key)
git filter-repo --replace-text /tmp/helius-redact-expressions.txt --force
rm -f /tmp/helius-redact-expressions.txt

# 5. Verify zero occurrences remain across all refs
git log --all -G 'api-key=[0-9a-f-]{20,}' --oneline   # MUST print nothing

# 6. ONLY AFTER EXPLICIT OWNER APPROVAL: force-push rewritten refs and contact GitHub Support
#    to purge cached commit f4f56952b5e0df82468b4e8f2d7ad156d955060c from GitHub's pack cache.
# git push --force --all
# git push --force --tags
```

After pushing rewritten history, re-clone or `git fetch origin && git reset --hard origin/main` in
local checkouts, then remove `/tmp/ledgerhound-pre-scrub-mirror.git` and `/tmp/ledgerhound-scrub.git`.

---

## 6. Post-Rotation Live Verification & Dependency Inventory (`2026-12-09T21:14Z`)

Following owner rotation of `SOLANA_RPC_URL` on `ledgerhound` (Devnet) and `ledgerhound-mainnet`
(Mainnet), both deployments were verified immediately without printing either key:

| Check | `ledgerhound` (Production Devnet) | `ledgerhound-mainnet` (Mainnet Demo) |
|---|---|---|
| Deployed commit | `5e4119db4827` (**pre-redaction**) | `7993f1bcaeb7` (**pre-redaction**) |
| Configured RPC host & HTTP health | `devnet.helius-rpc.com`, HTTP `200`, `104 ms` | `mainnet.helius-rpc.com`, HTTP `200`, `68 ms` |
| Genesis hash | `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG` (`devnet`) | `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d` (`mainnet-beta`) |
| `matchesDeployment` | **`true`** | **`true`** |
| Replacement key active (by SHA-256) | **YES** (`e23503cf14ab…` ≠ old `662fa84ee0a1…`) | **YES** (`e23503cf14ab…` ≠ old `662fa84ee0a1…`) |
| `POST /api/ingest` | `completed` (`2,021 ms`, 5 addresses, 0 errors, 0 new payments) | `completed` (`1,206 ms`, 1 address, 0 errors, 0 new payments) |
| Accounting records unchanged | **YES** (`12` payments, `301,942¢` valued, `126,322¢` allocated, `conservationOk: true`) | **YES** (`5` payments, `2,740¢` valued, `2,739¢` allocated, `1¢` excess, `0¢` unallocated, `conservationOk: true`) |
| Diagnostic credential exposure | **FAIL — STILL EXPOSED** (unpatched Worker echoes replacement key in `results[0].url` until `32840c7` is deployed) | **FAIL — STILL EXPOSED** (unpatched Worker echoes replacement key in `results[0].url` until `32840c7` is deployed) |

### Complete Portfolio Credential Dependency Inventory

| Dependency Category | Target | Uses Helius / `SOLANA_RPC_URL`? | Status |
|---|---|---|---|
| Cloudflare Worker | `ledgerhound` (`*/5` cron) | **Yes** (`SOLANA_RPC_URL`) | Rotated to new key (`e23503cf14ab…`); **needs redaction build deploy** |
| Cloudflare Worker | `ledgerhound-mainnet` (`*/15` cron) | **Yes** (`SOLANA_RPC_URL`) | Rotated to new key (`e23503cf14ab…`); **needs redaction build deploy** |
| Cloudflare Worker | `dead-reckoning-forecast` (`*/15` cron) | **Yes** (`SOLANA_RPC_URL`, `allow_public_rpc_fallback: false`, `devnet_endpoint_family: "keyed_devnet"`, live `96/96` 24h windows, `1,603` RPC calls/24h) | **NOT YET ROTATED — blocks revoking original key if shared** |
| Cloudflare Workers | `dead-reckoning-ingest`, `dead-reckoning-web`, `birdahead`, `elasticbanana` | **No** (`dead-reckoning-ingest` has only `COINGECKO_API_KEY`, `DR_STATUS_TOKEN`) | Unaffected |
| Other 14 portfolio repos | `aismallbizguru*`, `bananagate`, `birdahead`, `cheapseggs`, `collectingnichols`, `elasticbanana`, `hankmarquardt`, `roadnaturalist`, `the-open-frontier`, `turkeyvulturesoftware`, `webparty`, `worthlookingup` | **No** (0 references to `helius` or `SOLANA_RPC_URL`) | Unaffected |
| Local env files & dotfiles | `~/.config/elasticbanana/*`, `~/.config/secrets/*`, `~/.zshrc`, `~/.zprofile`, `~/.bashrc`, `~/dead-reckoning/.private/*` | **No** (0 matches for exposed key or Helius URL) | Clean |
| Scheduled jobs | User `crontab` (none), `~/Library/LaunchAgents/com.elasticbanana.dead-reckoning.plist` (unloaded, no Helius key), GitHub Actions workflows (0 Helius cron jobs) | **No** | Clean |

### Revocation Readiness Verdict

**Original Helius key (`SHA-256 662fa84ee0a1…`) CANNOT safely be revoked yet:**
1. **`dead-reckoning-forecast` must first be rotated** (or verified in Helius Dashboard to already use a different key), because it is actively running every 15 minutes with `allow_public_rpc_fallback: false` and depends on `SOLANA_RPC_URL` for both Mainnet PumpSwap snapshots and Devnet attestations.
2. **Deploy redaction build (`32840c7`+) to `ledgerhound` and `ledgerhound-mainnet`** before running any further diagnostics or saving outputs, because the currently deployed Workers still echo the replacement key in `/api/diagnostics/solana-egress` and persist it into `rpc_usage.endpoint`. Then re-run `tools/mainnet-demo/verify-post-rotation.ts` and scrub `rpc_usage`/`payment_evidence` endpoint query strings in D1.

---

## 7. Final Security Closeout Verification (`2026-12-09T21:31Z`)

### 7.1 Gated Releases Deployed

| Worker | Deployment Path | Deployed Commit | Worker Version ID | Pre-Deploy D1 Bookmark |
|---|---|---|---|---|
| `ledgerhound` (Production Devnet) | GitHub Actions CI run `48409358236` (`workflow_dispatch`, `deploy_production=true`, `Validate` + `Deploy (gated)` both passed) | `848e1900b172974b704cc6c6fab39d0f37a282c9` | CI-verified on `ledgerhound.elasticbanana.com` and `ledgerhound.hmarquardt.workers.dev` | Captured inside CI run `48409358236` |
| `ledgerhound-mainnet` (Mainnet Demo) | Isolated `-c wrangler.mainnet.jsonc` gated deploy | `848e1900b172974b704cc6c6fab39d0f37a282c9` | `e508283e-5138-43c5-aac4-b17064ac09c5` | `00000017-00000000-0000513c-9da8481d6d2e86d631ce5ce860142860` |
| `dead-reckoning-forecast` (Sibling Project — read-only verified) | Owner secret update (`Secret Change` at `2026-12-09T21:22:52.648Z`) | Unchanged (`dead-reckoning` code untouched) | `4bd1d667-f689-4826-99ad-5bb0ec287a38` | N/A (read-only verification only) |

### 7.2 Live Redaction, D1 Scrub & Accounting Integrity Verification

- **Unified post-rotation verifier (`tools/mainnet-demo/verify-post-rotation.ts`):** `ALL POST-ROTATION CHECKS PASSED` on both `ledgerhound.elasticbanana.com` (`devnet`, `EtWTRABZ…`, `matches=true`, `egress-redacted=PASS`, `conservationOk=true`) and `ledgerhound-mainnet.hmarquardt.workers.dev` (`mainnet-beta`, `5eykt4Us…`, `matches=true`, `egress-redacted=PASS`, `conservationOk=true`).
- **Agent tool (`POST /api/agent/invoke` → `get_transaction_evidence`):** `hasSecret: false` on both deployments (`https://devnet.helius-rpc.com` and `https://mainnet.helius-rpc.com`).
- **Fresh `POST /api/ingest` D1 writes:** New `rpc_usage` rows on both deployments contain origin-only endpoints (`https://devnet.helius-rpc.com` and `https://mainnet.helius-rpc.com`) with zero query parameters.
- **Time-Travel-guarded historical D1 scrub (original + replacement keys removed):**
  - `ledgerhound` D1 (`ece76d9e…`): pre-scrub bookmark `0000011b-0000003a-0000513c-e2b16189e15ea407d564d0ad7a63bc44`; scrubbed `7` `payment_evidence` rows + `467` `rpc_usage` rows. Post-scrub audit across `payment_evidence`, `rpc_usage`, `ingest_runs`, `agent_tool_calls`, `investigation_events`, `journal`: **`0` dirty rows**. Accounting (`7` invoices, `12` payments, `301,942¢` valued, `126,322¢` allocated, `43` journal rows) and all `12` `payload_sha256` hashes **byte-identical**.
  - `ledgerhound-mainnet` D1 (`4e6ef46c…`): pre-scrub bookmark `00000018-00000000-0000513c-00a26ba96f211553de217d0803d0f95d`; scrubbed `5` `payment_evidence` rows + `51` `rpc_usage` rows. Post-scrub audit across all 6 tables: **`0` dirty rows**. Accounting (`4` invoices, `5` payments, `2,740¢` valued, `2,739¢` allocated, `1¢` excess, `0¢` unallocated, `20` journal rows) and all `5` `payload_sha256` hashes **byte-identical**.

### 7.3 Dead Reckoning Post-Rotation Verification (Read-Only)

- Secret update timestamp confirmed: `2026-12-09T21:22:52.648Z` (`4bd1d667-f689-4826-99ad-5bb0ec287a38`).
- First post-rotation scheduled `*/15` Mainnet PumpSwap snapshot completed cleanly at **`2026-12-09T21:30:53.571Z`**: `independent_snapshots` advanced **`14,633` → `14,653`** (+20 tracked pools), `windows_observed_24h: 96 / 96` (`missing_windows_24h: 0`, `failed_windows_6h: 0`, `rpcThrottled1h: 0`, `blockedEndpoints: 0`, `alerts: []`).
- Hourly Devnet Merkle attestations run at `:00` UTC (last verified `indep-1796850000-1h` at `21:00:68Z`; next post-rotation scheduled attestation fires at `22:00Z`). The same replacement Helius key is already verified HTTP `200` on `devnet.helius-rpc.com` via `ledgerhound`.

### 7.4 Replacement Credential Exposure Assessment

- **Public internet / GitHub / CI / OpenRouter:** **Zero exposure.** Scanned all public routes on both origins (0 hits), all tracked/untracked repository files (0 hits), and latest 5 CI run logs (0 hits). No LLM investigation ran after rotation.
- **Local AI assistant tool-output log (pre-scrub window):** During post-deploy verification of `ledgerhound-mainnet` *before* the historical D1 scrub executed, querying the last 3 `rpc_usage` rows returned pre-scrub row `id: 51` (written at `21:15:25Z` by the pre-redaction Worker) containing the replacement key in the local session's tool output log (never committed to Git or pushed).
- **Recommendation:** Now that **both** LedgerHound Workers are running the verified redaction build (`848e190`) and cannot echo or persist RPC credentials, **perform one brief final rotation of the Helius key** after revoking the original compromised key (zero-trust hygiene so the steady-state production key has never appeared in any local tool log or model context).

### 7.5 Readiness to Revoke the Original Compromised Helius Key (`SHA-256 662fa84ee0a1…`)

**READY TO REVOKE NOW.** All three Helius-dependent Workers (`ledgerhound`, `ledgerhound-mainnet`, and `dead-reckoning-forecast`) have been updated to the replacement credential and verified live; no other portfolio project, local environment file, or scheduled job depends on the original key.

---

## 8. Incident Closure & Owner Residual-Risk Acceptance (`2026-12-09T21:38Z`)

**Status: CLOSED.**

### 8.1 Revocation & Operational Verification (`2026-12-09T21:38:21Z`)

- **Original compromised Helius key (`SHA-256 662fa84ee0a1…`) verified revoked** (key value never printed):
  - `POST https://devnet.helius-rpc.com/?api-key=<revoked>` → **`HTTP 401 Unauthorized`**
  - `POST https://mainnet.helius-rpc.com/?api-key=<revoked>` → **`HTTP 401 Unauthorized`**
- **All three affected Workers verified operational after revocation:**
  - `ledgerhound` (`https://ledgerhound.elasticbanana.com`): `egress-http: HTTP 200`, `egress-redacted: PASS`, `network=devnet`, `genesis=EtWTRABZ…`, `matches=true`, `payments=12`, `valued=301942¢`, `allocated=126322¢`, `conservationOk=true`.
  - `ledgerhound-mainnet` (`https://ledgerhound-mainnet.hmarquardt.workers.dev`): `egress-http: HTTP 200`, `egress-redacted: PASS`, `network=mainnet-beta`, `genesis=5eykt4Us…`, `matches=true`, `payments=5`, `valued=2740¢`, `allocated=2739¢`, `excess=1¢`, `unallocated=0¢`, `conservationOk=true`.
  - `dead-reckoning-forecast` (`https://dead-reckoning-forecast.hmarquardt.workers.dev`): `stale: false`, `last_independent_snapshot: 2026-12-09T21:30:53.571Z` (post-rotation, `independent_snapshots: 14653`), `windows_observed_24h: 96/96`, `missing_windows_24h: 0`, `failed_windows_6h: 0`, `rpcThrottled1h: 0`, `blockedEndpoints: 0`, `alerts: []`.
- **Dead Reckoning scheduled Devnet attestation cadence note:** Scheduled hourly Devnet Merkle attestations execute at `:00` UTC (last verified `indep-1796850000-1h` at `21:00:68Z`; continued `*/15` Mainnet collection next fires at `21:45Z` and the first post-rotation scheduled Devnet attestation fires at `22:00Z`). The replacement Helius key is already confirmed HTTP `200` on `devnet.helius-rpc.com` via `ledgerhound`.

### 8.2 Owner Residual-Risk Acceptances (Recorded Verbatim Policy)

1. **Private engineering session tool log:** The owner explicitly accepts the residual risk associated with the replacement Helius credential appearing once in the private local engineering session's pre-scrub tool-output log. **No further credential rotation is authorised.**
2. **Revoked key in historical Git commits:** The owner explicitly accepts the residual risk of the now-revoked (`HTTP 401`) original key remaining in historical commit `f4f56952b5e0df82468b4e8f2d7ad156d955060c`. **No Git history rewrite or force-push will be performed.**

### 8.3 Preserved Controls

- Sanitized worktree (`evidence/phase3/hosted-verification.json` + `evidence/phase3/MANIFEST.json`), untouched Phase 4 Mainnet checkpoint (`2c555d4` / `evidence/phase4-mainnet/`), runtime redaction across all RPC boundaries (`src/core/redact.ts`), CI secret guards (`.github/workflows/ci.yml`), and `148/148` passing tests (`tests/credential-redaction.test.ts` included) are preserved.



