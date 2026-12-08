/**
 * Local credential inspection for the live-validation tooling.
 *
 * Why this exists rather than `process.env` alone: the Worker reads its credential from
 * `.dev.vars` (Wrangler) while these tools run under plain Node, and the credential must
 * be *verified* without ever being printed, logged or written into an artifact. Everything
 * this module returns about a secret is non-invertible: presence, length and a truncated
 * SHA-256 fingerprint. No value is ever returned from a printer.
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

/** Parses the `KEY=value` / `# comment` format Wrangler and dotenv both accept. */
export function parseDotVars(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const equals = line.indexOf("=");
    if (equals <= 0) continue;
    const key = line.slice(0, equals).trim();
    let value = line.slice(equals + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    out.set(key, value);
  }
  return out;
}

/** Reads the first file that exists. Never throws for a missing file. */
export function readLocalSecrets(paths: readonly string[] = [".dev.vars", ".env"]): Map<string, string> {
  for (const path of paths) {
    if (existsSync(path)) return parseDotVars(readFileSync(path, "utf8"));
  }
  return new Map();
}

/**
 * Resolves a credential: an exported environment variable wins over the local file, which
 * is what CI and `wrangler secret`-style overrides expect.
 */
export function resolveSecret(key: string, local: Map<string, string>): string | null {
  const fromEnv = process.env[key];
  if (typeof fromEnv === "string" && fromEnv.trim().length > 0) return fromEnv.trim();
  const fromFile = local.get(key);
  if (typeof fromFile === "string" && fromFile.trim().length > 0) return fromFile.trim();
  return null;
}

export interface SecretStatus {
  readonly key: string;
  /** Where the value was found, never what it is. */
  readonly source: "environment" | "local_file" | "absent";
  readonly present: boolean;
  readonly length: number;
  /** First 12 hex characters of SHA-256, so two runs can prove they used the same key. */
  readonly fingerprint: string | null;
}

export function secretStatus(key: string, local: Map<string, string>): SecretStatus {
  const value = resolveSecret(key, local);
  if (value === null) return { key, source: "absent", present: false, length: 0, fingerprint: null };
  const source = process.env[key]?.trim() ? "environment" : "local_file";
  return { key, source, present: true, length: value.length, fingerprint: fingerprint(value) };
}

export function fingerprint(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

/**
 * Proves a path is ignored by Git rather than asserting it. Returns the matching rule so
 * the report can quote *why* the file is ignored instead of claiming it is.
 */
export function gitIgnoreStatus(path: string): { ignored: boolean; rule: string | null; tracked: boolean } {
  let ignored = false;
  let rule: string | null = null;
  try {
    const out = execFileSync("git", ["check-ignore", "-v", path], { encoding: "utf8" }).trim();
    ignored = out.length > 0;
    rule = out.split("\t")[0] ?? null;
  } catch {
    // exit code 1 means "not ignored", which is a result, not a failure.
    ignored = false;
  }
  let tracked = false;
  try {
    const out = execFileSync("git", ["ls-files", "--error-unmatch", path], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    tracked = out.trim().length > 0;
  } catch {
    tracked = false;
  }
  return { ignored, rule, tracked };
}
