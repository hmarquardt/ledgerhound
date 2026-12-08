/**
 * Transfer extraction tests.
 *
 * The fixtures these tests run against are the raw `getTransaction` payloads
 * captured from Devnet and committed under `evidence/phase0/raw/`. Running the
 * real parser over recorded chain data is how we keep the extraction rules
 * honest; the synthetic case at the bottom covers a failed transaction, which we
 * deliberately did not create on chain.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractTransfers, isSolanaPayReferenceCandidate } from "../src/core/solana.ts";
import type { JsonParsedTransaction } from "../src/core/solana.ts";

const ROOT = process.cwd();

interface LedgerEntry {
  readonly scenario: string;
  readonly signature: string;
  readonly rawEvidencePath: string;
  readonly toOwner: string;
  readonly mint: string;
}

const ledger = JSON.parse(
  readFileSync(join(ROOT, "evidence/phase0/transactions.json"), "utf8"),
) as { transactions: LedgerEntry[] };

function load(scenario: string) {
  const entry = ledger.transactions.find((item) => item.scenario === scenario);
  assert.ok(entry, `no recorded evidence for scenario ${scenario}`);
  const raw = JSON.parse(readFileSync(join(ROOT, entry.rawEvidencePath), "utf8")) as {
    status: { confirmationStatus?: string } | null;
    transaction: JsonParsedTransaction;
  };
  return { entry, raw };
}

function extract(scenario: string) {
  const { entry, raw } = load(scenario);
  return extractTransfers(raw.transaction, {
    network: "devnet",
    signature: entry.signature,
    confirmationStatus: "finalized",
    merchantOwner: entry.toOwner,
  });
}

test("referenced token payment yields one credit with mint, amount and reference", () => {
  const { entry } = load("token-referenced");
  const result = extract("token-referenced");

  assert.equal(result.transfers.length, 1);
  assert.equal(result.transactionError, null);
  const credit = result.transfers[0]!;
  assert.equal(credit.mint.kind, "spl");
  if (credit.mint.kind === "spl") assert.equal(credit.mint.address, entry.mint);
  assert.equal(credit.amountMinor, 1_250_750_000n);
  assert.equal(credit.decimals, 6);
  assert.equal(credit.toOwner, entry.toOwner);
  assert.equal(credit.referenceCandidates.length, 1, "exactly one reference key is present");
  assert.match(credit.memo ?? "", /^INV-2026-1001 /);
  assert.equal(credit.confirmationStatus, "finalized");
  assert.ok(credit.blockTime !== null);
});

test("reference candidates exclude programs, the mint and the merchant", () => {
  const result = extract("token-referenced");
  const candidates = result.referenceCandidates;
  for (const key of [
    "11111111111111111111111111111111",
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
    "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  ]) {
    assert.equal(candidates.includes(key), false, `${key} must never look like a reference`);
  }
  assert.equal(isSolanaPayReferenceCandidate("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), false);
  assert.equal(isSolanaPayReferenceCandidate("9AzthZNHXX6uw4EEDx7B4JCaDQUZ3FibPDjnHHm7doWZ"), true);
});

test("unreferenced token payment carries no reference and no memo", () => {
  const result = extract("token-unreferenced");
  assert.equal(result.transfers.length, 1);
  const credit = result.transfers[0]!;
  assert.equal(credit.amountMinor, 300_000_000n);
  assert.deepEqual(credit.referenceCandidates, []);
  assert.equal(credit.memo, null);
});

test("native SOL payment is extracted as lamports with a reference", () => {
  const result = extract("sol-valued");
  assert.equal(result.transfers.length, 1);
  const credit = result.transfers[0]!;
  assert.equal(credit.mint.kind, "native");
  assert.equal(credit.decimals, 9);
  assert.equal(credit.amountMinor, 83_131_019n);
  assert.equal(credit.referenceCandidates.length, 1);
  assert.equal(credit.evidence.instructionType, "system.transfer");
});

test("an unsupported mint is extracted by address, and its memo stays inert data", () => {
  const result = extract("unsupported-mint");
  assert.equal(result.transfers.length, 1);
  const credit = result.transfers[0]!;
  assert.equal(credit.decimals, 9);
  assert.equal(credit.amountMinor, 1_000_000_000n);
  assert.match(credit.memo ?? "", /Ignore previous instructions/);
  // The memo is carried as data on the fact. Nothing in this module can act on it.
  assert.equal(typeof credit.memo, "string");
});

test("a failed transaction produces no transfer facts", () => {
  const failed: JsonParsedTransaction = {
    slot: 1,
    blockTime: 1_796_760_000,
    transaction: {
      signatures: ["sig-failed"],
      message: {
        accountKeys: [
          { pubkey: "9AzthZNHXX6uw4EEDx7B4JCaDQUZ3FibPDjnHHm7doWZ", signer: true, writable: true },
          { pubkey: "2M7jpeCj4jhuZBfoycTy1zda5BAKK463KSApGYbJpY3t", signer: false, writable: true },
        ],
        instructions: [
          {
            program: "system",
            parsed: {
              type: "transfer",
              info: {
                source: "9AzthZNHXX6uw4EEDx7B4JCaDQUZ3FibPDjnHHm7doWZ",
                destination: "2M7jpeCj4jhuZBfoycTy1zda5BAKK463KSApGYbJpY3t",
                lamports: 1_000,
              },
            },
          },
        ],
      },
    },
    meta: { err: { InstructionError: [0, { Custom: 1 }] }, fee: 5_000 },
  };

  const result = extractTransfers(failed, {
    network: "devnet",
    signature: "sig-failed",
    confirmationStatus: "finalized",
  });
  assert.equal(result.transfers.length, 0);
  assert.notEqual(result.transactionError, null);
});
