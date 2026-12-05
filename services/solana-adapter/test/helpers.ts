import { generateKeyPairSync } from "node:crypto";
import { keypairFromSeed } from "../src/solana.ts";

/** Fresh throwaway Ed25519 keypair (tests never touch the real devnet keys). */
export function randomKeypair() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const d = (privateKey.export({ format: "jwk" }) as { d: string }).d;
  return keypairFromSeed(new Uint8Array(Buffer.from(d, "base64url")));
}
