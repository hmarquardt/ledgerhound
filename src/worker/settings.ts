/**
 * Worker configuration derived from environment variables and secrets.
 *
 * Secrets (ADMIN_TOKEN, COINGECKO_API_KEY) arrive as encrypted Wrangler secrets.
 * Nothing here is ever logged, echoed in an error, or written to D1.
 */

import { assertPolicyIsSound } from "../core/policy.ts";
import type { AcceptedMint, MerchantPolicy } from "../core/policy.ts";
import type { MintRef } from "../core/types.ts";
import type { D1Like } from "../db/d1.ts";

export interface Env {
  readonly DB: D1Like;
  readonly MERCHANT_ID?: string;
  readonly MERCHANT_NAME?: string;
  readonly MERCHANT_WALLET?: string;
  readonly NETWORK?: string;
  readonly POLICY_ID?: string;
  readonly DEFAULT_TOLERANCE_CENTS?: string;
  readonly ACCEPTED_MINTS_JSON?: string;
  readonly PRICE_MAX_SKEW_SECONDS?: string;
  readonly PRICE_MAX_AGE_SECONDS?: string;
  readonly CANDIDATE_WINDOW_CENTS?: string;
  readonly ADMIN_TOKEN?: string;
  readonly COINGECKO_API_KEY?: string;
  readonly COINGECKO_HOST?: string;
  readonly SOLANA_RPC_URL?: string;
  readonly INGEST_ENABLED?: string;
  readonly MAX_RPC_CALLS_PER_RUN?: string;
  readonly MAX_PRICE_CALLS_PER_RUN?: string;
  readonly PUBLIC_BASE_URL?: string;
  readonly CFLAB_SITE_ID?: string;
  readonly DEPLOY_COMMIT?: string;
  readonly INGEST_DEBUG_OVERRIDES?: string;
  // --- Phase 2: autonomous investigation -----------------------------------
  readonly OPENROUTER_API_KEY?: string;
  readonly OPENROUTER_MODEL?: string;
  /** OpenAI-compatible base URL; defaults to OpenRouter itself. */
  readonly OPENROUTER_BASE_URL?: string;
  readonly INVESTIGATIONS_ENABLED?: string;
  readonly MAX_INVESTIGATIONS_PER_RUN?: string;
  readonly MAX_TURNS_PER_INVESTIGATION?: string;
  readonly MAX_TOOL_CALLS_PER_INVESTIGATION?: string;
  readonly MAX_COST_MICROS_PER_INVESTIGATION?: string;
  readonly PHASE2_INFERENCE_CAP_MICROS?: string;
  readonly MAX_PRICE_CALLS_PER_INVESTIGATION?: string;
  /** Disable actionable Solana Pay URIs and QR codes for retired demonstration wallets. */
  readonly PAYMENT_REQUESTS_DISABLED?: string;
  /** Public demonstration lifecycle banner state: live | completed_awaiting_recovery | completed_funds_recovered. */
  readonly DEMO_STATUS?: string;
}

export interface Settings {
  readonly merchantId: string;
  readonly merchantName: string;
  readonly walletAddress: string;
  readonly network: "devnet" | "mainnet-beta";
  readonly policy: MerchantPolicy;
  readonly adminToken: string | null;
  readonly coingeckoKey: string | null;
  readonly coingeckoHost: "pro-api.coingecko.com" | "api.coingecko.com";
  readonly rpcEndpoint: string;
  readonly ingestEnabled: boolean;
  readonly maxRpcCallsPerRun: number;
  readonly maxPriceCallsPerRun: number;
  readonly publicBaseUrl: string | null;

  /** CFLab Analytics public Site ID (`as_...`). Empty means analytics is not emitted at all. */
  readonly cflabSiteId: string | null;
  /** Exact git commit this build was deployed from; surfaced by /api/version and /version.json. */
  readonly deployCommit: string | null;
  /** When enabled, the ingest endpoint accepts per-request budget overrides for testing. */
  readonly ingestDebugOverrides: boolean;
  // --- Phase 2 ------------------------------------------------------------
  readonly openRouterKey: string | null;
  readonly openRouterModel: string;
  readonly openRouterBaseUrl: string;
  readonly investigationsEnabled: boolean;
  readonly maxInvestigationsPerRun: number;
  readonly paymentRequestsDisabled: boolean;
  readonly demoStatus: "live" | "completed_awaiting_recovery" | "completed_funds_recovered";
  readonly investigationLimits: {
    readonly maxTurns: number;
    readonly maxToolCalls: number;
    readonly maxCostMicros: number;
    readonly maxPriceCalls: number;
    readonly aggregateCostCapMicros: number;
    readonly maxElapsedMs: number;
    readonly maxAttempts: number;
    readonly leaseSeconds: number;
  };
}

export class ConfigError extends Error {}

function parseDemoStatus(raw?: string): Settings["demoStatus"] {
  const value = (raw ?? "live").trim();
  if (value === "live" || value === "completed_awaiting_recovery" || value === "completed_funds_recovered") {
    return value;
  }
  throw new ConfigError(`unsupported DEMO_STATUS: ${value}`);
}

function required(env: Env, key: keyof Env): string {
  const value = env[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ConfigError(`missing required configuration: ${String(key)}`);
  }
  return value.trim();
}

function intOr(env: Env, key: keyof Env, fallback: number): number {
  const raw = env[key];
  if (typeof raw !== "string" || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ConfigError(`${String(key)} must be a non-negative integer`);
  }
  return parsed;
}

function parseAcceptedMints(raw: string): AcceptedMint[] {
  const parsed = JSON.parse(raw) as Array<{
    mint: string;
    decimals: number;
    symbol: string;
    method: "issuer_peg_usd" | "market_price";
    priceAssetId?: string | null;
  }>;
  return parsed.map((entry) => {
    const mint: MintRef =
      entry.mint === "native:SOL"
        ? { kind: "native", symbol: "SOL", decimals: 9 }
        : { kind: "spl", address: entry.mint.replace("spl:", ""), decimals: entry.decimals, symbol: null };
    return { mint, symbol: entry.symbol, method: entry.method, priceAssetId: entry.priceAssetId ?? null };
  });
}

export function loadSettings(env: Env): Settings {
  const network = (env.NETWORK ?? "devnet") as "devnet" | "mainnet-beta";
  if (network !== "devnet" && network !== "mainnet-beta") {
    throw new ConfigError(`unsupported NETWORK: ${network}`);
  }
  const policy: MerchantPolicy = {
    policyId: env.POLICY_ID ?? "ledgerhound-v1",
    network,
    acceptedMints: parseAcceptedMints(env.ACCEPTED_MINTS_JSON ?? "[]"),
    priceMaxSkewSeconds: intOr(env, "PRICE_MAX_SKEW_SECONDS", 600),
    priceMaxAgeSeconds: intOr(env, "PRICE_MAX_AGE_SECONDS", 3600),
    minimumConfirmation: "finalized",
    autoApplyUnreferenced: false,
    unreferencedCandidateWindowCents: BigInt(intOr(env, "CANDIDATE_WINDOW_CENTS", 100)),
    defaultSettlementToleranceCents: BigInt(intOr(env, "DEFAULT_TOLERANCE_CENTS", 0)),
  };
  assertPolicyIsSound(policy);

  return {
    merchantId: required(env, "MERCHANT_ID"),
    merchantName: required(env, "MERCHANT_NAME"),
    walletAddress: required(env, "MERCHANT_WALLET"),
    network,
    policy,
    adminToken: env.ADMIN_TOKEN && env.ADMIN_TOKEN.trim().length > 0 ? env.ADMIN_TOKEN.trim() : null,
    coingeckoKey:
      env.COINGECKO_API_KEY && env.COINGECKO_API_KEY.trim().length > 0 ? env.COINGECKO_API_KEY.trim() : null,
    coingeckoHost: (env.COINGECKO_HOST ?? "pro-api.coingecko.com") as Settings["coingeckoHost"],
    // The Devnet default exists so a local run works with no configuration. On Mainnet that default
    // would be dangerous: a missing secret would quietly point a money-handling deployment at the
    // wrong cluster. Mainnet therefore fails closed (ConfigError) instead of falling back.
    rpcEndpoint:
      env.SOLANA_RPC_URL ??
      (network === "mainnet-beta"
        ? (() => {
            throw new ConfigError("SOLANA_RPC_URL must be set on a mainnet-beta deployment");
          })()
        : "https://api.devnet.solana.com"),
    ingestEnabled: (env.INGEST_ENABLED ?? "1") === "1",
    maxRpcCallsPerRun: intOr(env, "MAX_RPC_CALLS_PER_RUN", 40),
    maxPriceCallsPerRun: intOr(env, "MAX_PRICE_CALLS_PER_RUN", 6),
    publicBaseUrl: env.PUBLIC_BASE_URL ?? null,
    // Registration of a CFLab Site is an owner-authorized action; until a Site ID exists the
    // collector is never emitted, so no page can post to it by accident.
    cflabSiteId: env.CFLAB_SITE_ID && /^as_[A-Za-z0-9]{8,64}$/.test(env.CFLAB_SITE_ID.trim()) ? env.CFLAB_SITE_ID.trim() : null,
    deployCommit: env.DEPLOY_COMMIT?.trim() || null,
    ingestDebugOverrides: (env.INGEST_DEBUG_OVERRIDES ?? "0") === "1",
    openRouterKey:
      env.OPENROUTER_API_KEY && env.OPENROUTER_API_KEY.trim().length > 0 ? env.OPENROUTER_API_KEY.trim() : null,
    // Measured choice, not a guess: the Phase 2.1 evaluation ran three candidates over five
    // exception snapshots. This model concluded 5/5 with 5/5 grounded findings; the cheaper
    // alternatives either never called a tool (0/5) or hallucinated evidence references and
    // stopped at 3/5. It costs about $0.09 per case, which is the price of not guessing.
    // Override with OPENROUTER_MODEL — the model is a deployment decision, not a dependency.
    openRouterModel: env.OPENROUTER_MODEL?.trim() || "anthropic/claude-sonnet-5.5",
    openRouterBaseUrl: env.OPENROUTER_BASE_URL?.trim() || "https://openrouter.ai/api/v1",
    investigationsEnabled: (env.INVESTIGATIONS_ENABLED ?? "1") === "1",
    maxInvestigationsPerRun: intOr(env, "MAX_INVESTIGATIONS_PER_RUN", 2),
    paymentRequestsDisabled: (env.PAYMENT_REQUESTS_DISABLED ?? "0") === "1",
    demoStatus: parseDemoStatus(env.DEMO_STATUS),
    investigationLimits: {
      maxTurns: intOr(env, "MAX_TURNS_PER_INVESTIGATION", 6),
      maxToolCalls: intOr(env, "MAX_TOOL_CALLS_PER_INVESTIGATION", 8),
      maxCostMicros: intOr(env, "MAX_COST_MICROS_PER_INVESTIGATION", 150_000),
      maxPriceCalls: intOr(env, "MAX_PRICE_CALLS_PER_INVESTIGATION", 3),
      aggregateCostCapMicros: intOr(env, "PHASE2_INFERENCE_CAP_MICROS", 5_000_000),
      // Six turns at the slowest measured per-turn latency plus tool execution, still well
      // inside the 180s lease so an abandoned run is recoverable.
      maxElapsedMs: 90_000,
      maxAttempts: 3,
      leaseSeconds: 180,
    },
  };
}
