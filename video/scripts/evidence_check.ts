/**
 * Fail-closed evidence-lock validator for the LedgerHound video workspace.
 *
 * Mirrors Dead Reckoning's anti-contradiction gate: confirms every MP4 recording,
 * PNG screenshot, and Mainnet acceptance record referenced by `video/scenes.json`
 * exists on disk, matches its locked SHA-256 digest, and agrees with persisted
 * Mainnet accounting invariants.
 *
 * Usage:
 *   node video/scripts/evidence_check.ts
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const VIDEO_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function sha256(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

interface LockEntry {
  readonly path: string;
  readonly sha256: string;
}

interface LockManifest {
  readonly checkpointCommit: string;
  readonly network: string;
  readonly genesisHash: string;
  readonly acceptanceRecord: LockEntry;
  readonly recordings: readonly LockEntry[];
  readonly screenshots: readonly LockEntry[];
}

interface SceneFile {
  readonly target_duration_s: number;
  readonly target_window_s: readonly [number, number];
  readonly scenes: ReadonlyArray<{
    readonly id: string;
    readonly target_duration_s: number;
    readonly narration: string;
    readonly sources: ReadonlyArray<{ readonly path: string }>;
  }>;
}

const lock = JSON.parse(readFileSync(resolve(VIDEO_DIR, "evidence-lock-manifest.json"), "utf8")) as LockManifest;
const scenes = JSON.parse(readFileSync(resolve(VIDEO_DIR, "scenes.json"), "utf8")) as SceneFile;
const narrationCfg = JSON.parse(readFileSync(resolve(VIDEO_DIR, "narration.config.json"), "utf8")) as {
  readonly paid_generation_authorized: boolean;
  readonly script_approved: boolean;
};

const errors: string[] = [];

const lockedHashes = new Map<string, string>();
for (const entry of [lock.acceptanceRecord, ...lock.recordings, ...lock.screenshots]) {
  const abs = resolve(VIDEO_DIR, entry.path);
  if (!existsSync(abs)) {
    errors.push(`missing locked asset: ${entry.path}`);
    continue;
  }
  const actual = sha256(abs);
  if (actual !== entry.sha256) {
    errors.push(`SHA-256 mismatch on ${entry.path}: expected ${entry.sha256.slice(0, 12)}…, got ${actual.slice(0, 12)}…`);
  }
  lockedHashes.set(entry.path, actual);
}

const acceptance = JSON.parse(readFileSync(resolve(VIDEO_DIR, lock.acceptanceRecord.path), "utf8")) as {
  readonly environment: { readonly network: string; readonly genesisHash: string };
  readonly checks: Record<string, boolean>;
  readonly accountingConservation: {
    readonly observedAfterReingest: {
      readonly valuedCents: number;
      readonly allocatedCents: number;
      readonly excessCents: number;
      readonly unallocatedCents: number;
      readonly conservationOk: boolean;
    };
  };
};

if (acceptance.environment.network !== "mainnet-beta" || acceptance.environment.genesisHash !== lock.genesisHash) {
  errors.push("acceptance-verification.json network/genesis mismatch");
}
for (const [k, v] of Object.entries(acceptance.checks)) {
  if (!v) errors.push(`acceptance check failed: ${k}`);
}
const cons = acceptance.accountingConservation.observedAfterReingest;
if (cons.valuedCents !== 2740 || cons.allocatedCents !== 2739 || cons.excessCents !== 1 || cons.unallocatedCents !== 0 || !cons.conservationOk) {
  errors.push("Mainnet accounting conservation mismatch");
}

const totalDuration = scenes.scenes.reduce((sum, s) => sum + s.target_duration_s, 0);
const [minS, maxS] = scenes.target_window_s;
if (totalDuration < minS || totalDuration > maxS) {
  errors.push(`total scene duration ${totalDuration}s outside [${minS}, ${maxS}]s`);
}

let totalWords = 0;
for (const scene of scenes.scenes) {
  totalWords += scene.narration.trim().split(/\s+/).length;
  for (const src of scene.sources) {
    if (!lockedHashes.has(src.path)) {
      errors.push(`scene ${scene.id} references unlocked asset: ${src.path}`);
    }
  }
}

if (!narrationCfg.script_approved && narrationCfg.paid_generation_authorized) {
  errors.push("paid_generation_authorized must remain false until script_approved is true");
}

if (errors.length > 0) {
  console.error("EVIDENCE LOCK CHECK FAILED:");
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(
  `EVIDENCE LOCK OK · ${lock.recordings.length} recordings, ${lock.screenshots.length} screenshots, 1 acceptance record verified · ${scenes.scenes.length} scenes, ${totalWords} words, ${totalDuration.toFixed(1)}s target (window ${minS}-${maxS}s) · paid_generation_authorized=${String(narrationCfg.paid_generation_authorized)}`,
);
