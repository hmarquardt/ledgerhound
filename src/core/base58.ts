/**
 * Minimal Base58 (Bitcoin alphabet) encoder/decoder.
 *
 * Solana renders keys and transaction signatures in Base58. This is pure
 * encoding — not a blockchain implementation — so it is implemented here rather
 * than pulled in as a dependency. Round-trip behaviour is unit tested.
 */

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

const INDEX: Record<string, number> = (() => {
  const map: Record<string, number> = {};
  for (let i = 0; i < ALPHABET.length; i += 1) map[ALPHABET.charAt(i)] = i;
  return map;
})();

export function base58Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  // Leading zero bytes are encoded as leading '1' characters and must not be
  // fed into the base conversion, or they would be absorbed and lost.
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  if (zeros === bytes.length) return "1".repeat(zeros);

  const digits: number[] = [0];
  for (let index = zeros; index < bytes.length; index += 1) {
    let carry = bytes[index] as number;
    for (let i = 0; i < digits.length; i += 1) {
      const value = (digits[i] as number) * 256 + carry;
      digits[i] = value % 58;
      carry = Math.floor(value / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "1".repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i -= 1) out += ALPHABET.charAt(digits[i] as number);
  return out;
}

export function base58Decode(value: string): Uint8Array {
  if (value.length === 0) return new Uint8Array();
  let leadingZeros = 0;
  while (leadingZeros < value.length && value.charAt(leadingZeros) === "1") leadingZeros += 1;
  const body = value.slice(leadingZeros);
  if (body.length === 0) return new Uint8Array(leadingZeros);

  const bytes: number[] = [0];
  for (const character of body) {
    const index = INDEX[character];
    if (index === undefined) throw new Error(`invalid base58 character: ${character}`);
    let carry = index;
    for (let i = 0; i < bytes.length; i += 1) {
      const total = (bytes[i] as number) * 58 + carry;
      bytes[i] = total & 0xff;
      carry = total >> 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  // `bytes` is little-endian with a possible leading zero word; drop it.
  while (bytes.length > 1 && bytes[bytes.length - 1] === 0) bytes.pop();

  const out = new Uint8Array(leadingZeros + bytes.length);
  for (let i = 0; i < bytes.length; i += 1) out[out.length - 1 - i] = bytes[i] as number;
  return out;
}

export function isBase58(value: string): boolean {
  if (value.length === 0) return false;
  for (const character of value) if (INDEX[character] === undefined) return false;
  return true;
}
