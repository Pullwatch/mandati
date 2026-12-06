// Preload for the public devnet RPC, which rate-limits: waits and repeats a JSON-RPC request that was
// refused with "Too many requests" (HTTP 429). Re-sending is safe: sendTransaction carries signed bytes.
// Import it, or pass --import. Other requests are untouched.
const RPC = process.env.SOLANA_RPC_URL?.trim() || "https://api.devnet.solana.com";
const plain = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url !== RPC) return plain(input, init);
  for (let attempt = 1; ; attempt++) {
    // A fresh timeout per attempt: the caller's signal would expire during the waits.
    const res = await plain(input, attempt === 1 ? init : { ...init, signal: AbortSignal.timeout(15_000) });
    if (res.status !== 429 || attempt >= 5) return res;
    await res.arrayBuffer();
    console.warn(`[rpc-retry] 429 from devnet RPC, attempt ${attempt}`);
    await new Promise((r) => setTimeout(r, 1000 * attempt));
  }
};
