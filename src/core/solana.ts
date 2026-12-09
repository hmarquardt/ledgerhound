/**
 * Solana evidence layer.
 *
 * Runtime-agnostic by design: this module uses only `fetch` and plain JSON. It
 * has zero npm dependencies, so identical code runs in Cloudflare Workers, in
 * Node tooling and in tests.
 *
 * Extraction policy: LedgerHound reads transactions with `encoding: "jsonParsed"`
 * and trusts only what the RPC has already decoded. It does not decode raw
 * instruction bytes and it does not infer ownership: a token credit is only
 * accepted when `meta.postTokenBalances` names the receiving account's owner.
 * Anything unparseable is dropped rather than guessed.
 */

import { redactSecretsInText } from "./redact.ts";
import type { ConfirmationStatus, MintRef, Network, TransferFact } from "./types.ts";

export interface RpcEndpointOptions {
  readonly endpoint: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

export interface RpcErrorDetails {
  readonly method: string;
  readonly httpStatus: number | null;
  readonly rpcCode: number | null;
  readonly message: string;
}

export class RpcError extends Error {
  readonly details: RpcErrorDetails;
  constructor(details: RpcErrorDetails) {
    super(`rpc ${details.method} failed: ${details.message}`);
    this.name = "RpcError";
    this.details = details;
  }
}

export interface RpcClient {
  call<T>(method: string, params: unknown[]): Promise<T>;
}

let requestCounter = 0;

export function createRpcClient(options: RpcEndpointOptions): RpcClient {
  const rawFetch = options.fetchImpl ?? fetch;
  // Same Workerd caveat as the market-data client: keep `this` bound to globalThis.
  const fetchImpl = rawFetch.bind(globalThis) as typeof fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  return {
    async call<T>(method: string, params: unknown[]): Promise<T> {
      requestCounter += 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(options.endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: requestCounter, method, params }),
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new RpcError({
            method,
            httpStatus: response.status,
            rpcCode: null,
            message: `HTTP ${response.status}`,
          });
        }
        const body = (await response.json()) as {
          result?: T;
          error?: { code: number; message: string };
        };
        if (body.error) {
          throw new RpcError({
            method,
            httpStatus: response.status,
            rpcCode: body.error.code,
            message: redactSecretsInText(body.error.message),
          });
        }
        if (body.result === undefined) {
          throw new RpcError({ method, httpStatus: response.status, rpcCode: null, message: "empty result" });
        }
        return body.result;
      } catch (error) {
        if (error instanceof RpcError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw new RpcError({ method, httpStatus: null, rpcCode: null, message: redactSecretsInText(message) });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Minimal structural types for jsonParsed responses
// ---------------------------------------------------------------------------

export interface JsonParsedAccountKey {
  readonly pubkey: string;
  readonly signer: boolean;
  readonly writable: boolean;
  readonly source?: string;
}

export interface JsonParsedInstruction {
  readonly program?: string;
  readonly programId?: string;
  readonly parsed?: unknown;
  readonly accounts?: readonly number[];
  readonly stackHeight?: number | null;
}

export interface TokenBalanceEntry {
  readonly accountIndex: number;
  readonly mint: string;
  readonly owner?: string;
  readonly uiTokenAmount?: {
    readonly amount: string;
    readonly decimals: number;
    readonly uiAmountString?: string;
  };
}

export interface JsonParsedTransaction {
  readonly slot: number;
  readonly blockTime: number | null;
  readonly transaction: {
    readonly signatures: readonly string[];
    readonly message: {
      readonly accountKeys: readonly JsonParsedAccountKey[];
      readonly instructions: readonly JsonParsedInstruction[];
    };
  };
  readonly meta: {
    readonly err: unknown;
    readonly fee: number;
    readonly preTokenBalances?: readonly TokenBalanceEntry[];
    readonly postTokenBalances?: readonly TokenBalanceEntry[];
    readonly innerInstructions?:
      | readonly {
          readonly index: number;
          readonly instructions: readonly JsonParsedInstruction[];
        }[]
      | null;
  } | null;
}

export interface SignatureStatus {
  readonly slot: number;
  readonly confirmations: number | null;
  readonly err: unknown;
  readonly confirmationStatus?: ConfirmationStatus;
}

export interface ExtractionWarning {
  readonly instructionIndex: number;
  readonly program: string;
  readonly reason: string;
}

export interface ExtractionResult {
  readonly transfers: readonly TransferFact[];
  readonly warnings: readonly ExtractionWarning[];
  /** Memo text, untrusted. Never interpreted as an instruction. */
  readonly memo: string | null;
  /** Read-only, non-signer account keys — the Solana Pay reference shape. */
  readonly referenceCandidates: readonly string[];
  readonly feePayer: string | null;
  readonly transactionError: string | null;
}

interface RawInstruction {
  readonly instruction: JsonParsedInstruction;
  readonly location: string;
}

function collectInstructions(tx: JsonParsedTransaction): RawInstruction[] {
  const out: RawInstruction[] = [];
  tx.transaction.message.instructions.forEach((instruction, index) => {
    out.push({ instruction, location: `top:${index}` });
  });
  for (const inner of tx.meta?.innerInstructions ?? []) {
    inner.instructions.forEach((instruction, index) => {
      out.push({ instruction, location: `inner:${inner.index}:${index}` });
    });
  }
  return out;
}

function parsedInfo(instruction: JsonParsedInstruction): Record<string, unknown> | null {
  const parsed = instruction.parsed;
  if (parsed && typeof parsed === "object" && "info" in parsed) {
    const info = (parsed as { info?: unknown }).info;
    if (info && typeof info === "object") return info as Record<string, unknown>;
  }
  return null;
}

function parsedType(instruction: JsonParsedInstruction): string | null {
  const parsed = instruction.parsed;
  if (parsed && typeof parsed === "object" && "type" in parsed) {
    const type = (parsed as { type?: unknown }).type;
    if (typeof type === "string") return type;
  }
  return null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Accounts that are read-only and non-signing but are never Solana Pay
 * references: program ids, sysvars and the canonical wrapped-SOL mint. Without
 * this filter every transaction would look like it carried a reference.
 */
const NON_REFERENCE_KEYS: ReadonlySet<string> = new Set([
  "11111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo",
  "ComputeBudget111111111111111111111111111111",
  "AddressLookupTab1e1111111111111111111111111",
  "BPFLoaderUpgradeab1e11111111111111111111111",
  "SysvarRent111111111111111111111111111111111",
  "SysvarC1ock11111111111111111111111111111111",
  "SysvarRecentB1ockHashes11111111111111111111",
  "Sysvar1nstructions1111111111111111111111111",
  "Ed25519SigVerify111111111111111111111111111",
  "KeccakSecp256k11111111111111111111111111111",
  "So11111111111111111111111111111111111111112",
]);

export function isSolanaPayReferenceCandidate(pubkey: string): boolean {
  return !NON_REFERENCE_KEYS.has(pubkey);
}

export function toBigIntAmount(value: string | number | bigint): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`unsafe integer amount ${value}; amounts must arrive as decimal strings`);
    }
    return BigInt(value);
  }
  if (!/^[0-9]+$/.test(value)) {
    throw new RangeError(`amount must be an unsigned integer string, received ${value}`);
  }
  return BigInt(value);
}

interface TokenContext {
  readonly network: Network;
  readonly signature: string;
  readonly confirmationStatus: ConfirmationStatus;
  readonly merchantOwner?: string;
  readonly referenceCandidates: readonly string[];
  readonly memo: string | null;
  readonly feePayer: string | null;
  readonly keyToIndex: ReadonlyMap<string, number>;
  readonly preBalances: readonly TokenBalanceEntry[];
  readonly postBalances: readonly TokenBalanceEntry[];
  readonly slot: number;
  readonly blockTime: number | null;
}

/**
 * Normalise a confirmed `getTransaction` result into transfer facts.
 *
 * `merchantOwner` restricts output to credits received by that wallet owner; the
 * application never ingests credits belonging to third parties.
 */
export function extractTransfers(
  tx: JsonParsedTransaction,
  options: {
    readonly network: Network;
    readonly signature: string;
    readonly confirmationStatus: ConfirmationStatus;
    readonly merchantOwner?: string;
  },
): ExtractionResult {
  const warnings: ExtractionWarning[] = [];
  const transfers: TransferFact[] = [];
  const { network, signature, confirmationStatus, merchantOwner } = options;

  const accountKeys = tx.transaction.message.accountKeys;
  const keyToIndex = new Map<string, number>();
  accountKeys.forEach((key, index) => {
    if (!keyToIndex.has(key.pubkey)) keyToIndex.set(key.pubkey, index);
  });

  // Solana Pay references are read-only, non-signer account keys that are not
  // programs, sysvars or the wrapped-SOL mint.
  const referenceCandidates = accountKeys
    .filter((key) => !key.signer && !key.writable && isSolanaPayReferenceCandidate(key.pubkey))
    .filter((key) => key.pubkey !== options.merchantOwner)
    .map((key) => key.pubkey);

  const instructions = collectInstructions(tx);

  let memo: string | null = null;
  for (const { instruction } of instructions) {
    if (instruction.program === "spl-memo" && typeof instruction.parsed === "string") {
      memo = instruction.parsed;
      break;
    }
  }

  const transactionError =
    tx.meta && tx.meta.err !== null && tx.meta.err !== undefined ? JSON.stringify(tx.meta.err) : null;

  const feePayer = accountKeys.find((key) => key.signer)?.pubkey ?? null;
  if (transactionError !== null) {
    // A failed transaction moved nothing. Emit no facts at all.
    return { transfers, warnings, memo, referenceCandidates, feePayer, transactionError };
  }
  if (tx.meta === null) {
    warnings.push({ instructionIndex: -1, program: "meta", reason: "transaction meta unavailable" });
    return { transfers, warnings, memo, referenceCandidates, feePayer, transactionError };
  }

  const context: TokenContext = {
    network,
    signature,
    confirmationStatus,
    merchantOwner,
    referenceCandidates,
    memo,
    feePayer,
    keyToIndex,
    preBalances: tx.meta.preTokenBalances ?? [],
    postBalances: tx.meta.postTokenBalances ?? [],
    slot: tx.slot,
    blockTime: tx.blockTime,
  };

  instructions.forEach(({ instruction, location }, ordinal) => {
    const program = instruction.program ?? instruction.programId ?? "unknown";
    const type = parsedType(instruction);
    const info = parsedInfo(instruction);
    if (!info) {
      if (program === "spl-token" || program === "system") {
        warnings.push({ instructionIndex: ordinal, program, reason: `unparsed ${location}` });
      }
      return;
    }

    if (program === "system" && type === "transfer") {
      const destination = asString(info.destination);
      const source = asString(info.source);
      const lamports = info.lamports;
      if (!destination || !source || lamports === undefined) {
        warnings.push({
          instructionIndex: ordinal,
          program,
          reason: `incomplete system transfer ${location}`,
        });
        return;
      }
      if (merchantOwner && destination !== merchantOwner) return;
      transfers.push({
        ingestKey: `${network}:${signature}:transfer:${transfers.length}`,
        transferIndex: transfers.length,
        network,
        signature,
        slot: tx.slot,
        blockTime: tx.blockTime,
        confirmationStatus,
        feePayer,
        fromAccount: source,
        fromOwner: source,
        toAccount: destination,
        toOwner: destination,
        mint: { kind: "native", symbol: "SOL", decimals: 9 },
        amountMinor: toBigIntAmount(lamports as string | number),
        decimals: 9,
        referenceCandidates,
        memo,
        evidence: {
          instructionIndex: ordinal,
          instructionType: "system.transfer",
          program,
          tokenAccountIndex: null,
        },
      });
      return;
    }

    if (program === "spl-token" && (type === "transfer" || type === "transferChecked")) {
      const emitted = tokenTransferFact(context, info, type, ordinal, location, warnings);
      if (emitted) {
        const transferIndex = transfers.length;
        transfers.push({
          ...emitted,
          transferIndex,
          ingestKey: `${network}:${signature}:transfer:${transferIndex}`,
        });
      }
    }
  });

  return { transfers, warnings, memo, referenceCandidates, feePayer, transactionError };
}

function tokenTransferFact(
  context: TokenContext,
  info: Record<string, unknown>,
  type: string | null,
  ordinal: number,
  location: string,
  warnings: ExtractionWarning[],
): Omit<TransferFact, "ingestKey"> | null {
  const destination = asString(info.destination);
  const source = asString(info.source);
  if (!destination || !source) {
    warnings.push({ instructionIndex: ordinal, program: "spl-token", reason: `incomplete ${type} ${location}` });
    return null;
  }
  const destIndex = context.keyToIndex.get(destination);
  const sourceIndex = context.keyToIndex.get(source);
  if (destIndex === undefined) {
    warnings.push({
      instructionIndex: ordinal,
      program: "spl-token",
      reason: "destination token account is not in the account keys",
    });
    return null;
  }
  const destBalance = context.postBalances.find((entry) => entry.accountIndex === destIndex);
  if (!destBalance || !destBalance.owner) {
    warnings.push({
      instructionIndex: ordinal,
      program: "spl-token",
      reason: "postTokenBalances does not identify the destination owner; credit not trusted",
    });
    return null;
  }
  if (context.merchantOwner && destBalance.owner !== context.merchantOwner) return null;

  const tokenAmount = info.tokenAmount as { amount?: unknown; decimals?: unknown } | undefined;
  const amount = tokenAmount?.amount !== undefined ? tokenAmount.amount : info.amount;
  if (amount === undefined) {
    warnings.push({ instructionIndex: ordinal, program: "spl-token", reason: `no amount on ${type} ${location}` });
    return null;
  }

  const sourceBalance =
    context.postBalances.find((entry) => entry.accountIndex === sourceIndex) ??
    context.preBalances.find((entry) => entry.accountIndex === sourceIndex);
  const mintAddress = asString(info.mint) ?? destBalance.mint ?? sourceBalance?.mint ?? null;
  if (!mintAddress) {
    warnings.push({ instructionIndex: ordinal, program: "spl-token", reason: "mint could not be resolved" });
    return null;
  }
  const decimals =
    (typeof tokenAmount?.decimals === "number" ? tokenAmount.decimals : undefined) ??
    destBalance.uiTokenAmount?.decimals ??
    sourceBalance?.uiTokenAmount?.decimals;
  if (typeof decimals !== "number") {
    warnings.push({
      instructionIndex: ordinal,
      program: "spl-token",
      reason: "token decimals could not be resolved",
    });
    return null;
  }

  return {
    transferIndex: -1, // replaced by the caller once the position is known
    network: context.network,
    signature: context.signature,
    slot: context.slot,
    blockTime: context.blockTime,
    confirmationStatus: context.confirmationStatus,
    feePayer: context.feePayer,
    fromAccount: source,
    fromOwner: sourceBalance?.owner ?? null,
    toAccount: destination,
    toOwner: destBalance.owner,
    mint: { kind: "spl", address: mintAddress, decimals, symbol: null },
    amountMinor: toBigIntAmount(amount as string | number),
    decimals,
    // The mint is read-only and non-signing but is never a reference.
    referenceCandidates: context.referenceCandidates.filter((key) => key !== mintAddress),
    memo: context.memo,
    evidence: {
      instructionIndex: ordinal,
      instructionType: `spl-token.${type}`,
      program: "spl-token",
      tokenAccountIndex: destIndex,
    },
  };
}

// ---------------------------------------------------------------------------
// RPC convenience wrappers
// ---------------------------------------------------------------------------

export const DEFAULT_DEVNET_ENDPOINT = "https://api.devnet.solana.com";

export function explorerUrl(network: Network, signature: string): string {
  return `https://explorer.solana.com/tx/${signature}${network === "devnet" ? "?cluster=devnet" : ""}`;
}

export function solscanUrl(network: Network, signature: string): string {
  return `https://solscan.io/tx/${signature}${network === "devnet" ? "?cluster=devnet" : ""}`;
}

export async function getSignatureStatus(
  client: RpcClient,
  signature: string,
): Promise<SignatureStatus | null> {
  const result = await client.call<{ value: (SignatureStatus | null)[] }>(
    "getSignatureStatuses",
    [[signature], { searchTransactionHistory: true }],
  );
  return result.value[0] ?? null;
}

export async function getParsedTransaction(
  client: RpcClient,
  signature: string,
  commitment: "confirmed" | "finalized" = "confirmed",
): Promise<JsonParsedTransaction | null> {
  return client.call<JsonParsedTransaction | null>("getTransaction", [
    signature,
    { encoding: "jsonParsed", commitment, maxSupportedTransactionVersion: 0 },
  ]);
}

export interface MintInfo {
  readonly address: string;
  readonly decimals: number;
  readonly supply: string;
  readonly mintAuthority: string | null;
  readonly freezeAuthority: string | null;
  readonly program: string;
  readonly slot: number;
}

/** Read mint identity from chain. Symbol claims are never trusted from chain. */
export async function getMintInfo(client: RpcClient, address: string): Promise<MintInfo | null> {
  const result = await client.call<{
    context: { slot: number };
    value: {
      owner: string;
      data: {
        program?: string;
        parsed?: {
          type?: string;
          info?: {
            decimals?: number;
            supply?: string;
            mintAuthority?: string | null;
            freezeAuthority?: string | null;
          };
        };
      };
    } | null;
  }>("getAccountInfo", [address, { encoding: "jsonParsed" }]);
  if (!result.value || !result.value.data.parsed?.info) return null;
  const info = result.value.data.parsed.info;
  if (result.value.data.parsed.type !== "mint") return null;
  return {
    address,
    decimals: info.decimals ?? 0,
    supply: info.supply ?? "0",
    mintAuthority: info.mintAuthority ?? null,
    freezeAuthority: info.freezeAuthority ?? null,
    program: result.value.data.program ?? result.value.owner,
    slot: result.context.slot,
  };
}

export async function getSolBalance(client: RpcClient, address: string): Promise<bigint> {
  const result = await client.call<{ context: { slot: number }; value: number }>("getBalance", [
    address,
    { commitment: "confirmed" },
  ]);
  return BigInt(result.value);
}

export interface SignatureInfo {
  readonly signature: string;
  readonly slot: number;
  readonly blockTime: number | null;
  readonly err: unknown;
}

/**
 * Cluster identity by genesis hash. Measured 2026-12-09 from the public endpoints themselves — a URL
 * that says "devnet" proves nothing, and a Mainnet deployment pointed at a Devnet endpoint would
 * reconcile Devnet traffic against real invoices.
 */
export const KNOWN_GENESIS_HASHES: Readonly<Record<string, string>> = {
  EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG: "devnet",
  "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d": "mainnet-beta",
  "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY": "testnet",
};

/** Asks the endpoint which cluster it is. */
export async function getGenesisHash(rpc: RpcClient): Promise<string> {
  return rpc.call<string>("getGenesisHash", []);
}

/** Newest-first signature page for an address. `before` paginates backwards. */
export async function getSignaturesForAddress(
  client: RpcClient,
  address: string,
  options: { limit: number; before?: string | null; commitment?: "confirmed" | "finalized" },
): Promise<SignatureInfo[]> {
  const config: Record<string, unknown> = {
    limit: options.limit,
    commitment: options.commitment ?? "finalized",
  };
  if (options.before) config.before = options.before;
  const result = await client.call<
    Array<{ signature: string; slot: number; blockTime: number | null; err: unknown }>
  >("getSignaturesForAddress", [address, config]);
  return result.map((entry) => ({
    signature: entry.signature,
    slot: entry.slot,
    blockTime: entry.blockTime,
    err: entry.err,
  }));
}
