"use client";
import { sealRings } from "../lib/seal.ts";

type Props = { hash: string | null; state: "blank" | "active" | "void"; label: string; draw?: boolean };

export function Seal({ hash, state, label, draw }: Props) {
  return (
    <svg className={`seal seal-${state}${draw ? " seal-draw" : ""}`} viewBox="0 0 200 200" role="img" aria-label={label}>
      {hash ? (
        sealRings(hash).map((r, i) => <path key={i} d={r.d} strokeWidth={r.width} pathLength={1} />)
      ) : (
        <>
          <circle cx="100" cy="100" r="95" strokeWidth="1" strokeDasharray="2 5" />
          <circle cx="100" cy="100" r="73" strokeWidth="0.8" strokeDasharray="2 5" />
          <circle cx="100" cy="100" r="48" strokeWidth="0.8" strokeDasharray="2 5" />
        </>
      )}
      <text x="100" y="101" textAnchor="middle" dominantBaseline="middle">₾</text>
    </svg>
  );
}
