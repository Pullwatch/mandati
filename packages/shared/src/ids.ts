// Prefixed IDs: mnd_ (mandate), ord_ (order), cart_ (cart), apr_ (approval).
// Body is lowercase [0-9a-z]; generated IDs use 20 chars of Crockford-style base32.

export const ID_PREFIXES = ["mnd", "ord", "cart", "apr"] as const;
export type IdPrefix = (typeof ID_PREFIXES)[number];

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

export function idPattern(prefix: IdPrefix): RegExp {
  return new RegExp(`^${prefix}_[0-9a-z]{8,32}$`);
}

export function newId(prefix: IdPrefix): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(20));
  let body = "";
  for (const b of bytes) body += ALPHABET[b & 31];
  return `${prefix}_${body}`;
}

export function isId(prefix: IdPrefix, value: string): boolean {
  return idPattern(prefix).test(value);
}
