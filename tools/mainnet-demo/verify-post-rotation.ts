/**
 * Post-rotation verification for both LedgerHound deployments (Devnet + Mainnet).
 *
 * Strictly read-only. Verifies after Helius credential rotation and Worker redeploy:
 *   1. Both deployments answer `/api/diagnostics/solana-egress` with `matchesDeployment: true`
 *      and zero exposed `?api-key=` or credential parameters.
 *   2. Both deployments retain exact, unchanged accounting conservation totals.
 *
 * Usage:
 *   DEVNET_ADMIN_TOKEN=... MAINNET_ADMIN_TOKEN=... node tools/mainnet-demo/verify-post-rotation.ts
 */

interface Target {
  readonly name: string;
  readonly base: string;
  readonly token: string;
  readonly expectedNetwork: "devnet" | "mainnet-beta";
  readonly expectedGenesis: string;
  readonly expectedConservation: {
    readonly payments: number;
    readonly valuedCents: number;
    readonly allocatedCents: number;
    readonly excessCents?: number;
    readonly unallocatedCents?: number;
  };
}

const DEVNET_TOKEN = process.env.DEVNET_ADMIN_TOKEN ?? "";
const MAINNET_TOKEN = process.env.MAINNET_ADMIN_TOKEN ?? "";

const TARGETS: readonly Target[] = [
  {
    name: "Production Devnet",
    base: "https://ledgerhound.elasticbanana.com",
    token: DEVNET_TOKEN,
    expectedNetwork: "devnet",
    expectedGenesis: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    expectedConservation: { payments: 12, valuedCents: 301942, allocatedCents: 126322 },
  },
  {
    name: "Isolated Mainnet Demo",
    base: "https://ledgerhound-mainnet.hmarquardt.workers.dev",
    token: MAINNET_TOKEN,
    expectedNetwork: "mainnet-beta",
    expectedGenesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
    expectedConservation: { payments: 5, valuedCents: 2740, allocatedCents: 2739, excessCents: 1, unallocatedCents: 0 },
  },
];

async function getJson(url: string, token: string): Promise<{ status: number; text: string; json: Record<string, unknown> | null }> {
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { status: res.status, text, json };
}

async function main(): Promise<void> {
  if (!DEVNET_TOKEN || !MAINNET_TOKEN) {
    console.error("Both DEVNET_ADMIN_TOKEN and MAINNET_ADMIN_TOKEN are required.");
    process.exit(1);
  }
  let failures = 0;
  const check = (label: string, ok: boolean, detail: string): void => {
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label} — ${detail}`);
    if (!ok) failures += 1;
  };

  for (const target of TARGETS) {
    console.log(`\n=== ${target.name} (${target.base}) ===`);
    const egress = await getJson(`${target.base}/api/diagnostics/solana-egress`, target.token);
    check("egress-http", egress.status === 200, `HTTP ${egress.status}`);
    const hasSecret = /(api[-_]?key|apikey|token)=[A-Za-z0-9._-]{12,}/i.test(egress.text);
    check("egress-redacted", !hasSecret, hasSecret ? "EXPOSED KEY DETECTED IN RESPONSE" : "no credentials in response");

    const id = (egress.json?.networkIdentity ?? null) as {
      genesisHash?: string;
      network?: string;
      matchesDeployment?: boolean;
    } | null;
    check(
      "network-identity",
      id?.matchesDeployment === true && id.network === target.expectedNetwork && id.genesisHash === target.expectedGenesis,
      `network=${String(id?.network)} genesis=${String(id?.genesisHash ?? "").slice(0, 12)}… matches=${String(id?.matchesDeployment)}`,
    );

    const results = (egress.json?.results ?? []) as Array<{ label?: string; ok?: boolean; httpStatus?: number | null }>;
    const configured = results.find((r) => r.label === "configured");
    check("rpc-healthy", configured?.ok === true, `HTTP ${String(configured?.httpStatus)}`);

    const status = await getJson(`${target.base}/api/status`, target.token);
    const s = status.json as Record<string, unknown> | null;
    const exp = target.expectedConservation;
    const accountingOk =
      status.status === 200 &&
      s?.conservationOk === true &&
      s?.payments === exp.payments &&
      s?.valuedCents === exp.valuedCents &&
      s?.allocatedCents === exp.allocatedCents &&
      (exp.excessCents === undefined || s?.excessCents === exp.excessCents) &&
      (exp.unallocatedCents === undefined || s?.unallocatedCents === exp.unallocatedCents);
    check(
      "accounting-unchanged",
      accountingOk,
      `payments=${String(s?.payments)} valued=${String(s?.valuedCents)} allocated=${String(s?.allocatedCents)} excess=${String(s?.excessCents)} conservationOk=${String(s?.conservationOk)}`,
    );
  }

  console.log(`\n${failures === 0 ? "ALL POST-ROTATION CHECKS PASSED." : `${failures} CHECK(S) FAILED.`}`);
  if (failures > 0) process.exit(1);
}

await main();
