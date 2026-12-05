// A banknote-style guilloché rosette derived from the mandate hash: same mandate, same seal.

export type SealRing = { d: string; width: number };

export function sealRings(hash: string): SealRing[] {
  const byte = (i: number) => parseInt(hash.slice((i * 2) % 62, ((i * 2) % 62) + 2), 16) || 0;
  const ring = (radius: number, depth: number, petals: number, phase: number, width: number): SealRing => {
    const steps = Math.max(240, petals * 14);
    let d = "";
    for (let s = 0; s <= steps; s++) {
      const a = (s / steps) * Math.PI * 2;
      const r = radius + depth * Math.sin(petals * a + phase);
      d += `${s ? "L" : "M"}${(100 + r * Math.cos(a)).toFixed(2)} ${(100 + r * Math.sin(a)).toFixed(2)}`;
    }
    return { d: `${d}Z`, width };
  };
  const rings: SealRing[] = [];
  const bands = [
    { radius: 84, depth: 7, petals: 18 + (byte(0) % 24), strands: 4 },
    { radius: 62, depth: 11, petals: 7 + (byte(1) % 11), strands: 5 },
    { radius: 36, depth: 9, petals: 5 + (byte(2) % 9), strands: 4 },
  ];
  bands.forEach((b, i) => {
    for (let s = 0; s < b.strands; s++) {
      rings.push(ring(b.radius, b.depth, b.petals, ((s / b.strands) * Math.PI * 2) + byte(3 + i) / 40, 0.55));
    }
  });
  rings.push(ring(95, 0, 1, 0, 1.4), ring(73, 0, 1, 0, 0.6), ring(48.5, 0, 1, 0, 0.6), ring(23, 1.6, 8 + (byte(7) % 8), 0, 0.8));
  return rings;
}
