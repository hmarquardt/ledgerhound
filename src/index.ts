/**
 * Cloudflare Worker entry point.
 *
 * fetch     — the HTTP surface (public payment page + admin workspace).
 * scheduled — the discovery pipeline, triggered by cron when ingestion is enabled.
 *
 * The Worker has no signing capability and no key material: it can read chain data,
 * call a market-data API and write to its own database. That is the whole authority
 * boundary.
 */

import { handleRequest } from "./api/router.ts";
import { runSweep } from "./agent/investigation/service.ts";
import { runPipeline } from "./pipeline/run.ts";
import { buildServices } from "./worker/services.ts";
import type { Env } from "./worker/settings.ts";

/**
 * Minimal structural types for the scheduled handler.
 *
 * Declared locally rather than pulling @cloudflare/workers-types into the shared
 * tsconfig, which would conflict with the Node types used by the tooling and tests.
 * The Worker bundle is type-checked against these, and wrangler validates the rest.
 */
interface ScheduledController {
  readonly scheduledTime: number;
  readonly cron: string;
}
interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let services;
    try {
      services = buildServices(env);
    } catch (error) {
      return new Response(
        JSON.stringify({ error: error instanceof Error ? error.message : "configuration error" }),
        { status: 500, headers: { "content-type": "application/json" } },
      );
    }
    return handleRequest(request, services);
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const services = buildServices(env);
    ctx.waitUntil(
      (async () => {
        if ((env.INGEST_ENABLED ?? "1") === "1") {
          const merchant = await services.merchantPromise;
          await runPipeline(
            {
              db: services.db,
              rpc: services.rpc,
              rpcEndpoint: services.settings.rpcEndpoint,
              coingecko: services.coingecko,
              merchant,
              policy: services.settings.policy,
              limits: {
                maxRpcCalls: services.settings.maxRpcCallsPerRun,
                maxPriceCalls: services.settings.maxPriceCallsPerRun,
              },
            },
            "cron",
          );
        }

        // The autonomous pass. It needs no prompt and no operator: new or materially
        // changed exceptions are queued after the pipeline has settled, and at most
        // MAX_INVESTIGATIONS_PER_RUN of them are investigated. Without a model
        // credential it does nothing at all, rather than queueing work it cannot do.
        if (services.settings.investigationsEnabled && services.provider.configured) {
          try {
            await runSweep(services);
          } catch (error) {
            // A failed investigation must never take the ingestion loop with it.
            console.error("investigation sweep failed:", error instanceof Error ? error.message : String(error));
          }
        }
      })(),
    );
  },
};
