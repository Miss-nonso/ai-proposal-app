// Letters and digits without look-alikes (no 0/O, 1/I/L), so a reference read
// over the phone is unambiguous.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export function newErrorReference(length = 8): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return `ERR-${out}`;
}

export const ERROR_REFERENCE_PATTERN = /^ERR-[A-Z0-9]{6,12}$/;
