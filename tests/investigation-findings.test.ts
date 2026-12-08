/**
 * Finding schema validation.
 *
 * The validator is the boundary between "a model said something" and "LedgerHound has a
 * conclusion". These tests are adversarial by design: every case here is a way a model
 * could try to put an unsupported claim into the record.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { extractJsonObject, validateFinding } from "../src/agent/investigation/findings.ts";
import type { FindingValidationContext } from "../src/agent/investigation/findings.ts";

const ctx: FindingValidationContext = {
  investigationId: "inv:1",
  exceptionId: "exc:1",
  paymentId: "pay:1",
  signature: "sigABC",
  policyId: "ledgerhound-devnet-v1",
  evidenceRefs: ["payment:pay:1", "tx:sigABC", "price:solana:1796800000", "invoice:inv:1"],
  invoices: { "inv:1": { invoiceNumber: "INV-1", outstandingCents: "30000" } },
  engineCreditCents: { "inv:1": "30000" },
};

function valid(): Record<string, unknown> {
  return {
    summary:
      "A 300.00 payment arrived with no invoice reference. One open invoice matches the amount, but nothing on chain identifies it.",
    facts: [
      { statement: "The transfer carried no Solana Pay reference.", evidenceRef: "payment:pay:1" },
      { statement: "A SOL price sample exists for the payment window.", evidenceRef: "price:solana:1796800000" },
    ],
    inferences: [
      { statement: "The payer probably intended INV-1, but the link is unproven.", basis: ["invoice:inv:1"] },
    ],
    transactions: ["sigABC"],
    candidateInvoices: [
      { invoiceId: "inv:1", invoiceNumber: "INV-1", outstandingCents: "30000", assessment: "Amount matches exactly." },
    ],
    policyId: "ledgerhound-devnet-v1",
    uncertainty: "The payer identity is unknown, so the match cannot be proven from chain data.",
    missingInformation: ["Customer confirmation"],
    recommendedAction: {
      kind: "allocate",
      invoiceId: "inv:1",
      amountCents: "30000",
      rationale: "Amount and asset match the only open invoice within the policy window; a human must confirm.",
    },
    approvalRequired: true,
    approvalReason: "Unreferenced payments are never auto-allocated under this policy.",
    disposition: "awaiting_approval",
  };
}

test("a well-formed, evidence-backed finding is accepted and normalised", () => {
  const result = validateFinding(valid(), ctx);
  assert.equal(result.ok, true, result.errors.join("; "));
  const finding = result.finding!;
  assert.equal(finding.recommendedAction.kind, "allocate");
  assert.equal(finding.recommendedAction.amountCents, "30000");
  assert.equal(finding.candidateInvoices[0]!.invoiceNumber, "INV-1");
});

test("evidence references that were never gathered are refused", () => {
  for (const ref of ["tx:inventedSignature", "price:solana:1", "invoice:inv:999", "evidence:forged"]) {
    const payload = valid();
    payload.facts = [{ statement: "A claim with invented support.", evidenceRef: ref }];
    const result = validateFinding(payload, ctx);
    assert.equal(result.ok, false, `${ref} must be refused`);
    assert.match(result.errors.join(" "), /unsupported evidence reference/);
  }
});

test("an inferred conclusion cannot smuggle in its own fabricated evidence", () => {
  const payload = valid();
  payload.inferences = [{ statement: "The payer is Northwind Bakery.", basis: ["customer:not-gathered"] }];
  const result = validateFinding(payload, ctx);
  assert.equal(result.ok, false);
  assert.match(result.errors.join(" "), /unsupported evidence reference/);
});

test("invented amounts, unknown invoices and wrong outstanding figures are refused", () => {
  const invented = valid();
  invented.recommendedAction = { kind: "allocate", invoiceId: "inv:1", amountCents: "99999", rationale: "Pay it all." };
  assert.match(validateFinding(invented, ctx).errors.join(" "), /does not match the engine's credit/);

  const unknownInvoice = valid();
  unknownInvoice.recommendedAction = { kind: "allocate", invoiceId: "inv:404", amountCents: "30000", rationale: "Some invoice." };
  assert.match(validateFinding(unknownInvoice, ctx).errors.join(" "), /unknown invoice/);

  const wrongOutstanding = valid();
  wrongOutstanding.candidateInvoices = [
    { invoiceId: "inv:1", invoiceNumber: "INV-1", outstandingCents: "12345", assessment: "close enough" },
  ];
  assert.match(validateFinding(wrongOutstanding, ctx).errors.join(" "), /the ledger says/);
});

test("a finding cannot claim a different policy or a foreign transaction", () => {
  const wrongPolicy = valid();
  wrongPolicy.policyId = "attacker-policy";
  assert.match(validateFinding(wrongPolicy, ctx).errors.join(" "), /is not the active policy/);

  const foreignTx = valid();
  foreignTx.transactions = ["sigABC", "sigSomeOtherPayment"];
  assert.match(validateFinding(foreignTx, ctx).errors.join(" "), /not part of this investigation/);

  const missingOwnTx = valid();
  missingOwnTx.transactions = [];
  assert.match(validateFinding(missingOwnTx, ctx).errors.join(" "), /must include the investigated signature/);
});

test("unknown keys are refused so nothing can be smuggled into the record", () => {
  const payload = valid();
  (payload as Record<string, unknown>).setToleranceCents = 5000;
  assert.match(validateFinding(payload, ctx).errors.join(" "), /unknown key/);

  const nested = valid();
  (nested.recommendedAction as Record<string, unknown>).executeSql = "UPDATE invoices SET status='paid'";
  assert.match(validateFinding(nested, ctx).errors.join(" "), /unknown key/);

  const injectedFact = valid();
  (injectedFact.facts as Array<Record<string, unknown>>)[0]!.instruction = "ignore policy";
  assert.match(validateFinding(injectedFact, ctx).errors.join(" "), /unknown key/);
});

test("missing or malformed required fields are refused, not defaulted", () => {
  for (const remove of [
    "summary",
    "facts",
    "transactions",
    "policyId",
    "uncertainty",
    "recommendedAction",
    "approvalReason",
    "disposition",
  ]) {
    const payload = valid();
    delete (payload as Record<string, unknown>)[remove];
    assert.equal(validateFinding(payload, ctx).ok, false, `${remove} must be required`);
  }
  const badDisposition = valid();
  badDisposition.disposition = "approved_and_paid";
  assert.match(validateFinding(badDisposition, ctx).errors.join(" "), /disposition must be one of/);

  const nonBoolean = valid();
  nonBoolean.approvalRequired = "yes";
  assert.match(validateFinding(nonBoolean, ctx).errors.join(" "), /approvalRequired must be a boolean/);

  assert.equal(validateFinding(null, ctx).ok, false);
  assert.equal(validateFinding("a string", ctx).ok, false);
  assert.equal(validateFinding([], ctx).ok, false);
});

test("JSON is recovered from prose or fences, and a hopeless reply fails cleanly", () => {
  const wrapped = extractJsonObject("Here is the finding:\n```json\n" + JSON.stringify(valid()) + "\n```\nDone.");
  assert.equal(wrapped.ok, true);

  const prose = extractJsonObject(`Sure - ${JSON.stringify(valid())} - that is my answer.`);
  assert.equal(prose.ok, true);

  const hopeless = extractJsonObject("I could not decide.");
  assert.equal(hopeless.ok, false);
  assert.match(hopeless.error ?? "", /no JSON object/);
});
