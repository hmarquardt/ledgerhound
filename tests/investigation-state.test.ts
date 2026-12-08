/**
 * The investigation state machine.
 *
 * States and transitions are the contract the UI and the report rely on, so they are
 * pinned: only declared transitions are legal, terminal states cannot be resurrected in
 * place, and the content fingerprint is stable for identical inputs and different for
 * material changes.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  IllegalTransition,
  TERMINAL_STATES,
  assertTransition,
  canTransition,
  isClaimable,
  isTerminal,
} from "../src/agent/investigation/types.ts";
import type { InvestigationState } from "../src/agent/investigation/types.ts";
import { fingerprintException } from "../src/agent/investigation/fingerprint.ts";

const ALL_STATES: InvestigationState[] = [
  "queued",
  "claimed",
  "investigating",
  "evidence_gathered",
  "recommendation_produced",
  "awaiting_approval",
  "resolved",
  "deferred",
  "failed",
  "budget_exhausted",
];

test("the lifecycle covers every required stage", () => {
  for (const required of [
    "queued",
    "claimed",
    "investigating",
    "evidence_gathered",
    "recommendation_produced",
    "awaiting_approval",
    "resolved",
    "deferred",
    "failed",
    "budget_exhausted",
  ] as InvestigationState[]) {
    assert.ok(ALL_STATES.includes(required));
  }
  assert.deepEqual(
    [...TERMINAL_STATES].sort(),
    ["budget_exhausted", "failed", "resolved"],
  );
  for (const state of TERMINAL_STATES) assert.equal(isTerminal(state), true);
  assert.equal(isTerminal("awaiting_approval"), false);
});

test("the happy path is a legal chain and skips are refused", () => {
  const chain: InvestigationState[] = [
    "queued",
    "claimed",
    "investigating",
    "evidence_gathered",
    "recommendation_produced",
    "awaiting_approval",
    "resolved",
  ];
  for (let index = 1; index < chain.length; index += 1) {
    assert.ok(
      canTransition(chain[index - 1] as InvestigationState, chain[index] as InvestigationState),
      `${chain[index - 1]} -> ${chain[index]} must be allowed`,
    );
  }

  // A queued investigation cannot jump straight to a conclusion.
  assert.equal(canTransition("queued", "resolved"), false);
  assert.equal(canTransition("queued", "awaiting_approval"), false);
  // A resolved investigation cannot be reopened in place.
  assert.equal(canTransition("resolved", "queued"), false);
  assert.equal(canTransition("resolved", "investigating"), false);
  // Nor can a failure be turned into an approval.
  assert.equal(canTransition("failed", "awaiting_approval"), false);

  assert.throws(() => assertTransition("queued", "resolved"), IllegalTransition);
});

test("only queued and deferred work is claimable, and deferral is retryable", () => {
  for (const state of ALL_STATES) {
    assert.equal(isClaimable(state), state === "queued" || state === "deferred", `${state} claimability`);
  }
  // Every state can reach a stop or a retry, so nothing can wedge.
  for (const state of ALL_STATES) {
    if (isTerminal(state)) continue;
    const exits = ALL_STATES.filter((candidate) => canTransition(state, candidate));
    assert.ok(exits.length > 0, `${state} must have an exit`);
  }
});

test("the exception fingerprint is stable for identical inputs and changes materially otherwise", async () => {
  const base = {
    exceptionId: "exc:1",
    kind: "unidentified_payment",
    reasonCodes: ["reference_missing", "overpayment"],
    paymentId: "pay:1",
    paymentValueCents: 30000,
    paymentState: "excepted",
    referenceMatched: null,
    invoiceCandidates: ["INV-2:30000:open", "INV-1:5000:open"],
  };

  const first = await fingerprintException(base);
  const again = await fingerprintException(base);
  assert.equal(first, again);
  assert.equal(first.length, 32);

  // Reason-code order is not material.
  assert.equal(
    await fingerprintException({ ...base, reasonCodes: [...base.reasonCodes].reverse() }),
    first,
  );
  // Candidate order is not material.
  assert.equal(
    await fingerprintException({ ...base, invoiceCandidates: [...base.invoiceCandidates].reverse() }),
    first,
  );

  // These are material.
  assert.notEqual(await fingerprintException({ ...base, paymentValueCents: 30001 }), first);
  assert.notEqual(await fingerprintException({ ...base, paymentState: "reconciled" }), first);
  assert.notEqual(await fingerprintException({ ...base, invoiceCandidates: ["INV-2:0:paid"] }), first);
  assert.notEqual(await fingerprintException({ ...base, kind: "overpayment" }), first);
});
