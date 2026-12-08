/**
 * Composition root for the investigator inside the Worker.
 *
 * Keeps the route handlers and the scheduled handler from each assembling their own
 * version of the runner's dependencies — there is one place that decides which model,
 * which budgets and which merchant an investigation runs against.
 */

import type { RunnerConfig, SweepResult } from "./runner.ts";
import { runInvestigationSweep } from "./runner.ts";
import type { Services } from "../../worker/services.ts";

export async function runnerConfigFrom(services: Services): Promise<RunnerConfig> {
  const merchant = await services.merchantPromise;
  return {
    db: services.db,
    merchant,
    policy: services.settings.policy,
    provider: services.provider,
    coingecko: services.coingecko,
    rpc: services.rpc,
    limits: services.settings.investigationLimits,
    now: () => new Date(),
  };
}

/**
 * One autonomous pass. Returns what happened so the caller (cron or an operator) can
 * report it; the caller never has to interpret the outcome of individual cases.
 */
export async function runSweep(services: Services, maxInvestigations?: number): Promise<SweepResult> {
  const config = await runnerConfigFrom(services);
  return runInvestigationSweep(config, maxInvestigations ?? services.settings.maxInvestigationsPerRun);
}
