// Ed25519 mandate signing via WebCrypto (Node 22 and modern browsers).
import { IntentMandate, SignedMandate } from "./schemas.ts";
import type { IntentMandate as IntentMandateT, SignedMandate as SignedMandateT } from "./schemas.ts";
import { b64ToBytes, bytesToB64, canonicalJson, sha256Hex, utf8 } from "./encoding.ts";

const MANDATE_DOMAIN = "mandati:intent-mandate:v1\n";
// PKCS#8 header for a raw 32-byte Ed25519 seed.
const PKCS8_ED25519_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

export interface Signer {
  publicKey: string; // raw 32 bytes, base64
  privateKey: CryptoKey;
}

/** The exact bytes that get signed: a domain tag plus canonical JSON of the mandate. */
export function mandateSigningBytes(mandate: IntentMandateT): Uint8Array {
  return utf8(MANDATE_DOMAIN + canonicalJson(mandate));
}

/** sha256 hex of the signing bytes; the audit log and chain program reference this. */
export function mandateHash(mandate: IntentMandateT): Promise<string> {
  return sha256Hex(mandateSigningBytes(mandate));
}

async function publicKeyOf(key: CryptoKey): Promise<string> {
  const jwk = await globalThis.crypto.subtle.exportKey("jwk", key);
  if (!jwk.x) throw new Error("could not export Ed25519 public key");
  return bytesToB64(b64ToBytes(jwk.x.replace(/-/g, "+").replace(/_/g, "/").padEnd(44, "=")));
}

export async function generateSigner(): Promise<Signer> {
  const pair = (await globalThis.crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  return { privateKey: pair.privateKey, publicKey: await publicKeyOf(pair.publicKey) };
}

/** Deterministic signer from a 32-byte seed. For fixtures and tests only. */
export async function signerFromSeed(seed: Uint8Array): Promise<Signer> {
  if (seed.length !== 32) throw new Error("Ed25519 seed must be 32 bytes");
  const pkcs8 = new Uint8Array(PKCS8_ED25519_PREFIX.length + 32);
  pkcs8.set(PKCS8_ED25519_PREFIX);
  pkcs8.set(seed, PKCS8_ED25519_PREFIX.length);
  const privateKey = await globalThis.crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  return { privateKey, publicKey: await publicKeyOf(privateKey) };
}

export async function signMandate(mandate: IntentMandateT, signer: Signer): Promise<SignedMandateT> {
  const parsed = IntentMandate.parse(mandate);
  const sig = await globalThis.crypto.subtle.sign({ name: "Ed25519" }, signer.privateKey, mandateSigningBytes(parsed));
  return { mandate: parsed, signature: { alg: "ed25519", publicKey: signer.publicKey, value: bytesToB64(new Uint8Array(sig)) } };
}

/** True only if the input is a schema-valid SignedMandate whose signature verifies. Never throws. */
export async function verifySignedMandate(input: unknown): Promise<boolean> {
  const parsed = SignedMandate.safeParse(input);
  if (!parsed.success) return false;
  const { mandate, signature } = parsed.data;
  try {
    const pub = b64ToBytes(signature.publicKey);
    const sig = b64ToBytes(signature.value);
    if (pub.length !== 32 || sig.length !== 64) return false;
    const key = await globalThis.crypto.subtle.importKey("raw", pub, { name: "Ed25519" }, false, ["verify"]);
    return await globalThis.crypto.subtle.verify({ name: "Ed25519" }, key, sig, mandateSigningBytes(mandate));
  } catch {
    return false;
  }
}
