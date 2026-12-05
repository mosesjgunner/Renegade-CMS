import { createHash } from 'node:crypto'

export const maxPublicBlock = 256 * 1024
const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'

/** CIDv1 (raw codec, SHA2-256 multihash), base32 lowercase without padding. */
export function rawCid(bytes: Uint8Array): string {
  const encoded = Buffer.concat([
    Buffer.of(1, 0x55, 0x12, 32),
    createHash('sha256').update(bytes).digest(),
  ])
  let value = 0
  let bits = 0
  let out = 'b'
  for (const byte of encoded) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += alphabet[(value >>> bits) & 31]
    }
  }
  return bits ? out + alphabet[(value << (5 - bits)) & 31] : out
}
