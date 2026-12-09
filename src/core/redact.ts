/**
 * Credential redaction for RPC endpoints, diagnostics, logs, and errors.
 *
 * Pure and dependency-free so identical sanitization runs in Cloudflare Workers,
 * Node evidence collectors, database writes, agent tool outputs, and tests.
 *
 * Why this exists: RPC providers such as Helius, Alchemy, and QuickNode embed API
 * credentials directly inside the endpoint URL (query parameters, path tokens, or
 * basic-auth userinfo). Any diagnostic, error string, database audit row, or tool
 * payload that echoes an endpoint verbatim leaks the secret.
 */

const SENSITIVE_QUERY_PARAM =
  /([?&](?:api[-_]?key|apikey|token|key|secret|auth|access[-_]?token|password|sig|x[-_]?api[-_]?key)=)[^&#\s"'<>]+/gi;

const URL_USERINFO = /(https?:\/\/)[^/@\s"'<>]+@/gi;

const BEARER_TOKEN = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi;

const OPENROUTER_KEY = /\bsk-or-v1-[A-Za-z0-9]{10,}\b/g;

const COINGECKO_HEADER_KEY = /((?:x-cg-(?:pro|demo)-api-key)["'\s:=]+)[A-Za-z0-9_-]{10,}/gi;

/**
 * Strips credentials from an RPC endpoint while preserving operator-useful identity.
 *
 * For HTTP(S) URLs, returns only `protocol//host` (dropping userinfo, path-embedded
 * keys such as `/v2/<key>`, query parameters such as `?api-key=<key>`, and fragments).
 * Non-URL labels (e.g. `"scripted"`, `"seeded"`) pass through after text scrubbing.
 */
export function sanitizeRpcEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return `${parsed.protocol}//${parsed.host}`;
    } catch {
      return redactSecretsInText(trimmed);
    }
  }
  return redactSecretsInText(trimmed);
}

/**
 * Scrubs secret-shaped substrings from arbitrary error messages, HTTP snippets, or logs.
 */
export function redactSecretsInText(text: string): string {
  return text
    .replace(SENSITIVE_QUERY_PARAM, "$1[REDACTED]")
    .replace(URL_USERINFO, "$1[REDACTED]@")
    .replace(BEARER_TOKEN, "$1[REDACTED]")
    .replace(OPENROUTER_KEY, "sk-or-v1-[REDACTED]")
    .replace(COINGECKO_HEADER_KEY, "$1[REDACTED]");
}
