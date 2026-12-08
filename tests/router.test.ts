/**
 * Route-level regressions.
 *
 * The investigation id is derived from an exception id, so it contains colons. An id that
 * 404s because a link percent-encoded it is a broken product, so segment decoding is
 * pinned here along with the checks that must not be bypassed by encoding.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { __testables } from "../src/api/router.ts";

const INVESTIGATION_ID =
  "inv:exc:pay:devnet:2AnYVSg4EEctbEzn3wp9o64qmkBQAU9EwkCbpgYmhvHmVMauZSZbg1iZEJU6NesELDAn9bLHWEuPHaaF4bybuxzb:0:unidentified_payment:c0730e4f93b6";

test("an investigation id survives percent-encoding in the path", () => {
  const encoded = encodeURIComponent(INVESTIGATION_ID);
  assert.notEqual(encoded, INVESTIGATION_ID);
  assert.equal(__testables.safeDecode(encoded), INVESTIGATION_ID);

  // An unencoded id is passed through unchanged.
  assert.equal(__testables.safeDecode(INVESTIGATION_ID), INVESTIGATION_ID);

  // Malformed escapes must not throw: the lookup fails and the route 404s.
  assert.equal(__testables.safeDecode("%E0%A4%A"), "%E0%A4%A");
});

test("a decoded segment cannot escape its own path segment", () => {
  assert.equal(__testables.safeDecode("..%2F..%2Finvoices"), "..%2F..%2Finvoices");
  assert.equal(__testables.safeDecode("%2e%2e%2fadmin"), "%2e%2e%2fadmin");
});
