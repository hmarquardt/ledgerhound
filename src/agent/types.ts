/** The contract between LedgerHound's two engines. */

import type { ObjectSchema } from "./validate.ts";

export interface Proposal {
  /** What the agent recommends. Nothing here moves money or writes accounting state. */
  readonly kind: "allocate" | "escalate" | "no_action";
  readonly paymentId: string;
  readonly invoiceId: string | null;
  readonly amountCents: string;
  readonly toleranceAppliedCents: string;
  readonly rationale: string;
  readonly policyId: string;
  readonly evidenceRefs: readonly string[];
  /** Structurally true: a proposal is never executable without a human decision. */
  readonly requiresHumanApproval: true;
}

export interface ToolResult {
  readonly ok: boolean;
  readonly tool: string;
  readonly summary: string;
  readonly data: unknown;
  /** Stable identifiers pointing at immutable evidence a reviewer can re-check. */
  readonly evidenceRefs: readonly string[];
  readonly proposal?: Proposal;
  readonly error?: string;
}

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: ObjectSchema;
  /** True when the tool spends CoinGecko credits and therefore draws on a budget. */
  readonly spendsApiCredits: boolean;
  readonly execute: (ctx: ToolContext, args: Record<string, string | number | boolean>) => Promise<ToolResult>;
}

export interface ToolContext {
  readonly db: import("../db/d1.ts").D1Like;
  readonly merchant: import("../db/rows.ts").MerchantRow;
  readonly policy: import("../core/policy.ts").MerchantPolicy;
  readonly coingecko: import("../core/coingecko.ts").CoinGeckoClient | null;
  readonly rpc: import("../core/solana.ts").RpcClient | null;
  readonly nowIso: () => string;
  readonly budget: { priceCalls: number; maxPriceCalls: number };
  readonly audit: (entry: AuditEntry) => Promise<void>;
  readonly runId: string | null;
}

export interface AuditEntry {
  readonly id: string;
  readonly at: string;
  readonly tool: string;
  readonly inputJson: string;
  readonly ok: boolean;
  readonly error: string | null;
  readonly resultDigest: string;
  readonly evidenceRefsJson: string;
  readonly proposalJson: string | null;
  readonly durationMs: number;
  readonly runId: string | null;
}
