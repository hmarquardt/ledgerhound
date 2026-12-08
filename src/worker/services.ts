/** Composition root: builds the runtime services the Worker needs. */

import { CoinGeckoClient } from "../core/coingecko.ts";
import { createRpcClient } from "../core/solana.ts";
import type { RpcClient } from "../core/solana.ts";
import { OpenRouterProvider } from "../agent/model/openrouter.ts";
import type { ModelProvider } from "../agent/model/types.ts";
import type { D1Like } from "../db/d1.ts";
import type { MerchantRow } from "../db/rows.ts";
import { getMerchant } from "../db/queries.ts";
import { upsertMerchant } from "../db/store.ts";
import { loadSettings } from "./settings.ts";
import type { Env, Settings } from "./settings.ts";

export interface Services {
  readonly env: Env;
  readonly settings: Settings;
  readonly db: D1Like;
  readonly rpc: RpcClient;
  readonly coingecko: CoinGeckoClient | null;
  /** Model provider for the investigator; `configured` is false without a key. */
  readonly provider: ModelProvider;
  readonly merchantPromise: Promise<MerchantRow>;
  nowIso(): string;
  nowSeconds(): number;
}

/**
 * Ensures the merchant row exists and matches configuration.
 *
 * Runs on first use per isolate; it is idempotent (upsert on primary key) so a cold
 * start, a redeploy or a config change all converge.
 */
async function ensureMerchant(env: Env, settings: Settings): Promise<MerchantRow> {
  const now = new Date().toISOString();
  await upsertMerchant(env.DB, {
    id: settings.merchantId,
    displayName: settings.merchantName,
    walletAddress: settings.walletAddress,
    network: settings.network,
    policy: settings.policy,
    now,
  });
  const row = await getMerchant(env.DB);
  if (!row) throw new Error("merchant row missing after bootstrap");
  return row;
}

export function buildServices(env: Env, now: () => Date = () => new Date()): Services {
  const settings = loadSettings(env);
  const coingecko = settings.coingeckoKey
    ? new CoinGeckoClient({ apiKey: settings.coingeckoKey, host: settings.coingeckoHost })
    : null;
  const provider = new OpenRouterProvider({
    apiKey: settings.openRouterKey,
    model: settings.openRouterModel,
    baseUrl: settings.openRouterBaseUrl,
  });
  return {
    env,
    settings,
    db: env.DB,
    rpc: createRpcClient({ endpoint: settings.rpcEndpoint }),
    coingecko,
    provider,
    merchantPromise: ensureMerchant(env, settings),
    nowIso: () => now().toISOString(),
    nowSeconds: () => Math.floor(now().getTime() / 1000),
  };
}
