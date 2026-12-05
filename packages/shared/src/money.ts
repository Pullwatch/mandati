// Money is always integer tetri (1 GEL = 100 tetri). Never use floats for amounts.

const GEL_RE = /^(\d{1,12})(?:\.(\d{1,2}))?$/;

export function assertTetri(t: number): void {
  if (!Number.isSafeInteger(t)) throw new Error(`tetri must be a safe integer, got ${t}`);
}

/** "12.5" -> 1250, "80" -> 8000. Rejects negatives, more than 2 decimals, commas, floats. */
export function gelToTetri(gel: string): number {
  const m = GEL_RE.exec(gel.trim());
  if (!m) throw new Error(`invalid GEL amount: "${gel}"`);
  const t = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  assertTetri(t);
  return t;
}

/** 1250 -> "12.50" */
export function tetriToGel(t: number): string {
  assertTetri(t);
  const sign = t < 0 ? "-" : "";
  const a = Math.abs(t);
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

/** 1250 -> "12.50 ₾" (user-facing) */
export function formatGel(t: number): string {
  return `${tetriToGel(t)} ₾`;
}

export function sumTetri(values: readonly number[]): number {
  let total = 0;
  for (const v of values) {
    assertTetri(v);
    total += v;
  }
  assertTetri(total);
  return total;
}
