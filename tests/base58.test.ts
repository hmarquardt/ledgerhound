import assert from "node:assert/strict";
import { test } from "node:test";
import { base58Decode, base58Encode, isBase58 } from "../src/core/base58.ts";

test("base58 encodes the canonical Solana vectors", () => {
  // System program id is 32 zero bytes.
  const zeros = new Uint8Array(32);
  assert.equal(base58Encode(zeros), "11111111111111111111111111111111");
  assert.equal(base58Decode("11111111111111111111111111111111").length, 32);
});

test("base58 round-trips arbitrary bytes, including leading zeros", () => {
  const cases: number[][] = [
    [],
    [0],
    [0, 0, 1],
    [1, 2, 3, 4, 5],
    [255, 254, 253, 252],
    Array.from({ length: 64 }, (_, index) => (index * 37) % 256),
  ];
  for (const bytes of cases) {
    const encoded = base58Encode(Uint8Array.from(bytes));
    assert.deepEqual(Array.from(base58Decode(encoded)), bytes, `roundtrip failed for ${bytes.join(",")}`);
  }
});

test("base58 emits no ambiguous characters", () => {
  const encoded = base58Encode(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
  assert.doesNotMatch(encoded, /[0OIl]/);
  assert.equal(isBase58(encoded), true);
});

test("base58Decode rejects invalid characters", () => {
  assert.throws(() => base58Decode("0OIl"));
  assert.equal(isBase58("0"), false);
});
