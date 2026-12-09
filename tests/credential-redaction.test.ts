import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { redactSecretsInText, sanitizeRpcEndpoint } from "../src/core/redact.ts";
import { createRpcClient, RpcError } from "../src/core/solana.ts";
import { probeNetworkIdentity, probeSolanaEgress } from "../src/api/diagnostics.ts";
import { logRpcUsage, recordVerifiedTransfers, upsertMerchant } from "../src/db/store.ts";
import { invokeTool } from "../src/agent/tools.ts";
import type { ToolContext } from "../src/agent/types.ts";
import type { TransferFact } from "../src/core/types.ts";
import type { MerchantRow } from "../src/db/rows.ts";
import { buildPolicy } from "../tools/phase0/scenario.ts";
import { freshDatabase } from "./helpers/sqlite-d1.ts";

const FAKE_SECRET = "deadbeef-1111-2222-3333-444455556666";
const KEYED_HELIUS_URL = `https://mainnet.helius-rpc.com/?api-key=${FAKE_SECRET}`;
const KEYED_ALCHEMY_URL = `https://solana-mainnet.g.alchemy.com/v2/secret-path-token-987654321`;
const USERINFO_URL = `https://rpcuser:supersecretpass@rpc.example.com/solana?token=${FAKE_SECRET}`;

const TEST_POLICY = buildPolicy({
  testUsdcMint: "21iBJv1vsZc2DNFZ8PWZf5NLzND9CGAmQX9ZDXZGw2Lj",
  testUsdcDecimals: 6,
  unsupportedMint: "3v2GntHW7tFjHFhJrL2V4dExMoyyAK7wrbVpNdj3fb4B",
  unsupportedDecimals: 9,
});

test("sanitizeRpcEndpoint strips query keys, path tokens, fragments and userinfo", () => {
  assert.equal(sanitizeRpcEndpoint(KEYED_HELIUS_URL), "https://mainnet.helius-rpc.com");
  assert.equal(sanitizeRpcEndpoint(KEYED_ALCHEMY_URL), "https://solana-mainnet.g.alchemy.com");
  assert.equal(sanitizeRpcEndpoint(USERINFO_URL), "https://rpc.example.com");
  assert.equal(sanitizeRpcEndpoint("scripted"), "scripted");
  assert.equal(sanitizeRpcEndpoint("solana-rpc:getTransaction:jsonParsed (captured)"), "solana-rpc:getTransaction:jsonParsed (captured)");
});

test("redactSecretsInText scrubs query keys, userinfo, bearer tokens and API headers", () => {
  const fakeOpenRouter = ["sk", "or", "v1", "abcdef0123456789abcdef"].join("-");
  const raw = [
    `fetch failed for ${KEYED_HELIUS_URL}&cluster=mainnet`,
    `auth=Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9`,
    `or=${fakeOpenRouter}`,
    `cg x-cg-pro-api-key: CG-SecretKey1234567890`,
    `basic=${USERINFO_URL}`,
  ].join(" | ");
  const scrubbed = redactSecretsInText(raw);
  assert.ok(!scrubbed.includes(FAKE_SECRET), "must not contain query API key");
  assert.ok(!scrubbed.includes("supersecretpass"), "must not contain basic-auth password");
  assert.ok(!scrubbed.includes("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"), "must not contain bearer token");
  assert.ok(!scrubbed.includes("abcdef0123456789abcdef"), "must not contain openrouter key");
  assert.ok(!scrubbed.includes("CG-SecretKey1234567890"), "must not contain coingecko key");
});

test("diagnostics never echo RPC API keys in probe results or error snippets", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const body = typeof init?.body === "string" ? init.body : "";
    if (url === KEYED_HELIUS_URL && body.includes("getHealth")) {
      return new Response(`{"jsonrpc":"2.0","error":{"message":"failed at ${KEYED_HELIUS_URL}"}}`, { status: 401 });
    }
    if (url === KEYED_HELIUS_URL && body.includes("getGenesisHash")) {
      throw new Error(`network reset connecting to ${KEYED_HELIUS_URL}`);
    }
    return new Response(`{"jsonrpc":"2.0","result":"ok","id":1}`, { status: 200 });
  }) as typeof fetch;

  try {
    const egress = await probeSolanaEgress(KEYED_HELIUS_URL, "mainnet-beta");
    const serialized = JSON.stringify(egress);
    assert.ok(!serialized.includes(FAKE_SECRET), "egress response must never contain RPC API key");
    assert.equal(egress.configured, "mainnet.helius-rpc.com");
    assert.equal(egress.results[0]?.url, "https://mainnet.helius-rpc.com");

    const identity = await probeNetworkIdentity(KEYED_HELIUS_URL, "mainnet-beta");
    assert.ok(!JSON.stringify(identity).includes(FAKE_SECRET), "networkIdentity detail must never contain RPC API key");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("createRpcClient redacts endpoint credentials from thrown transport errors", async () => {
  const client = createRpcClient({
    endpoint: KEYED_HELIUS_URL,
    fetchImpl: (async () => {
      throw new Error(`getaddrinfo ENOTFOUND ${KEYED_HELIUS_URL}`);
    }) as typeof fetch,
  });

  await assert.rejects(
    () => client.call("getHealth", []),
    (err: unknown) => {
      assert.ok(err instanceof RpcError);
      assert.ok(!err.message.includes(FAKE_SECRET), "RpcError message must redact API key");
      assert.ok(!err.details.message.includes(FAKE_SECRET), "RpcError details must redact API key");
      return true;
    },
  );
});

test("database stores and agent evidence tool never persist or return keyed RPC URLs", async () => {
  const db = freshDatabase();
  const now = "2026-12-09T20:00:00.000Z";
  const merchantId = "merchant-redact-test";
  await upsertMerchant(db, {
    id: merchantId,
    displayName: "Redact Test",
    walletAddress: "Ek5fPTgzhuHwYRYqkcxGBDa7HhYsBMVBwzqozbZVQPDC",
    network: "devnet",
    policy: TEST_POLICY,
    now,
  });

  await logRpcUsage(db, {
    endpoint: KEYED_HELIUS_URL,
    method: "getHealth",
    ok: true,
    httpStatus: 200,
    runId: null,
    at: now,
  });
  const usageRow = await db.prepare(`SELECT endpoint FROM rpc_usage LIMIT 1`).first<{ endpoint: string }>();
  assert.equal(usageRow?.endpoint, "https://mainnet.helius-rpc.com");

  const sig = "2rUNGfbLNbJWskGLaG9uVA2VNMdWzoP97NWjzKvWCazQoEP4NTaKn7XLjRZpjLxYaEN9ScdmKNtkuFpdNS2qtdH3";
  const fact: TransferFact = {
    ingestKey: `devnet:${sig}:transfer:0`,
    transferIndex: 0,
    network: "devnet",
    signature: sig,
    slot: 1,
    blockTime: 1796845492,
    confirmationStatus: "finalized",
    feePayer: "2SVntN2jSzvxewZC1zMgBWYx3275mBHe1FziWJPxyHj3",
    fromAccount: "2SVntN2jSzvxewZC1zMgBWYx3275mBHe1FziWJPxyHj3",
    fromOwner: "2SVntN2jSzvxewZC1zMgBWYx3275mBHe1FziWJPxyHj3",
    toAccount: "Ek5fPTgzhuHwYRYqkcxGBDa7HhYsBMVBwzqozbZVQPDC",
    toOwner: "Ek5fPTgzhuHwYRYqkcxGBDa7HhYsBMVBwzqozbZVQPDC",
    mint: { kind: "native", symbol: "SOL", decimals: 9 },
    decimals: 9,
    amountMinor: 1_000_000n,
    memo: null,
    referenceCandidates: [],
    evidence: { instructionIndex: 0, instructionType: "system.transfer", program: "system", tokenAccountIndex: null },
  };
  await recordVerifiedTransfers(db, {
    merchantId,
    network: "devnet",
    signature: sig,
    slot: 1,
    blockTime: 1796845492,
    confirmationStatus: "finalized",
    evidenceId: `ev:devnet:${sig}`,
    payloadJson: "{}",
    payloadSha256: "abc123",
    rpcEndpoint: KEYED_HELIUS_URL,
    transfers: [fact],
    now,
  });

  const evRow = await db.prepare(`SELECT rpc_endpoint FROM payment_evidence LIMIT 1`).first<{ rpc_endpoint: string }>();
  assert.equal(evRow?.rpc_endpoint, "https://mainnet.helius-rpc.com");

  // Simulate a legacy pre-patch row containing an unredacted key and prove the agent tool still scrubs it.
  db.db.prepare(`UPDATE payment_evidence SET rpc_endpoint = ? WHERE id = ?`).run(KEYED_HELIUS_URL, `ev:devnet:${sig}`);
  const merchant = (await db.prepare(`SELECT * FROM merchants WHERE id = ?`).bind(merchantId).first<MerchantRow>())!;
  const ctx: ToolContext = {
    db,
    merchant,
    policy: TEST_POLICY,
    rpc: null,
    coingecko: null,
    nowIso: () => now,
    runId: null,
    budget: { priceCalls: 0, maxPriceCalls: 0 },
    audit: async () => {},
  };
  const outcome = await invokeTool(ctx, "get_transaction_evidence", { paymentId: `pay:devnet:${sig}:0` });
  assert.equal(outcome.result.ok, true);
  assert.ok(!JSON.stringify(outcome).includes(FAKE_SECRET), "agent tool output must redact legacy unredacted rpc_endpoint");
});

test("committed evidence artifacts contain no unredacted RPC API keys or bearer tokens", () => {
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(json|txt|log|sql|md)$/i.test(entry.name)) out.push(full);
    }
    return out;
  };
  for (const file of walk("evidence")) {
    const content = readFileSync(file, "utf8");
    assert.ok(!/(api[-_]?key|apikey)=[A-Za-z0-9._-]{12,}/i.test(content), `unredacted API key found in ${file}`);
    assert.ok(!/\bsk-or-v1-[A-Za-z0-9]{10,}\b/.test(content), `unredacted OpenRouter key found in ${file}`);
    assert.ok(!/\bBearer [A-Za-z0-9._~+/=-]{20,}/.test(content), `unredacted Bearer token found in ${file}`);
  }
});
