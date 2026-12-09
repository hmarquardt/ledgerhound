/**
 * Admin-only connectivity diagnostics.
 *
 * WHY THIS EXISTS: the Phase 1 report recorded `api.devnet.solana.com` returning
 * `403 Your IP or provider is blocked from this endpoint` to Cloudflare Worker egress, and the
 * only way to know whether that is still true — or whether another endpoint accepts Worker
 * egress — is to ask *from inside the Worker*. A laptop reaching the endpoint proves nothing.
 *
 * The probe is bounded and read-only: a fixed, short list of endpoints, one `getHealth` call
 * each, 5 s timeout, no retries, no credentials in the output. It is a deployment diagnostic,
 * not a data path, and it is behind the admin token.
 */

export interface EndpointProbe {
  readonly label: string;
  /** Origin only (`https://host`). Query strings, path tokens and userinfo are stripped before echoing. */
  readonly url: string;
  /** Host only. Full URLs may carry an API key in a query string and are never echoed. */
  readonly host: string;
  readonly ok: boolean;
  readonly httpStatus: number | null;
  readonly latencyMs: number;
  readonly bodySnippet: string;
}

/** Re-exported for callers that only import the API layer. */
import { redactSecretsInText, sanitizeRpcEndpoint } from "../core/redact.ts";
import { KNOWN_GENESIS_HASHES } from "../core/solana.ts";
export { KNOWN_GENESIS_HASHES };

/** Public Devnet endpoints that might accept serverless egress. No keys are invented here. */
export const CANDIDATE_DEVNET_ENDPOINTS: ReadonlyArray<{ label: string; url: string }> = [
  { label: "solana-public-devnet", url: "https://api.devnet.solana.com" },
  { label: "helius-devnet", url: "https://devnet.helius-rpc.com" },
  { label: "ankr-devnet", url: "https://rpc.ankr.com/solana_devnet" },
  { label: "onfinality-devnet", url: "https://solana-devnet.api.onfinality.io/public" },
  { label: "soo-devnet", url: "https://rpc.devnet.soo.network/rpc" },
  { label: "nodies-devnet", url: "https://solana-devnet.nodies.app" },
];

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid";
  }
}

async function probe(label: string, url: string, timeoutMs = 5000): Promise<EndpointProbe> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
      signal: controller.signal,
    });
    const text = await response.text();
    const ok = response.ok && /"result"\s*:\s*"ok"/.test(text);
    const safeUrl = sanitizeRpcEndpoint(url);
    return {
      label,
      url: safeUrl,
      host: hostOf(url),
      ok,
      httpStatus: response.status,
      latencyMs: Date.now() - started,
      bodySnippet: redactSecretsInText(text.slice(0, 160).replace(/\s+/g, " ")),
    };
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    return {
      label,
      url: sanitizeRpcEndpoint(url),
      host: hostOf(url),
      ok: false,
      httpStatus: null,
      latencyMs: Date.now() - started,
      bodySnippet: aborted ? `no response within ${timeoutMs}ms` : redactSecretsInText(String(error)).slice(0, 160),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probes the configured endpoint first (labelled `configured`), then the public candidates.
 * Sequential on purpose: a parallel burst is exactly what an abuse filter rejects, and this
 * diagnostic must not be the reason an endpoint fails.
 */
/**
 * Asks the configured endpoint for its genesis hash and names the cluster.
 *
 * Separate from the reachability probe because it is the check that catches a *wrong* endpoint:
 * reachable but Mainnet is worse than unreachable, and a Devnet deployment must refuse to run
 * against the wrong cluster.
 */
export async function probeNetworkIdentity(configuredUrl: string, expectedNetwork: string): Promise<{
  readonly genesisHash: string | null;
  readonly network: string;
  readonly expected: string;
  readonly matchesDeployment: boolean;
  readonly detail: string;
}> {
  const expected = expectedNetwork;
  try {
    const response = await fetch(configuredUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash" }),
      signal: AbortSignal.timeout(5000),
    });
    const text = await response.text();
    const parsed = JSON.parse(text) as { result?: string; error?: { message?: string } };
    const genesisHash = typeof parsed.result === "string" ? parsed.result : null;
    const network = genesisHash ? (KNOWN_GENESIS_HASHES[genesisHash] ?? "unknown") : "unknown";
    return {
      genesisHash,
      network,
      expected,
      matchesDeployment: genesisHash !== null && network === expected,
      detail: genesisHash
        ? `${network} genesis ${genesisHash.slice(0, 12)}…`
        : redactSecretsInText(`HTTP ${response.status}: ${(parsed.error?.message ?? text).slice(0, 120)}`),
    };
  } catch (error) {
    return {
      genesisHash: null,
      network: "unknown",
      expected,
      matchesDeployment: false,
      detail: redactSecretsInText(String(error)).slice(0, 160),
    };
  }
}

export async function probeSolanaEgress(configuredUrl: string, expected = "devnet"): Promise<{
  readonly configured: string;
  readonly results: readonly EndpointProbe[];
  readonly anyUsable: boolean;
  readonly networkIdentity: Awaited<ReturnType<typeof probeNetworkIdentity>>;
  readonly ranAt: string;
}> {
  const results: EndpointProbe[] = [await probe("configured", configuredUrl)];
  for (const candidate of CANDIDATE_DEVNET_ENDPOINTS) {
    if (candidate.url === configuredUrl) continue;
    results.push(await probe(candidate.label, candidate.url));
  }
  return {
    configured: hostOf(configuredUrl),
    results,
    anyUsable: results.some((entry) => entry.ok),
    networkIdentity: await probeNetworkIdentity(configuredUrl, expected),
    ranAt: new Date().toISOString(),
  };
}
