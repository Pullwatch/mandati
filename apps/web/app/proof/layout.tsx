import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Shell } from "../../components/Shell.tsx";
import "../(wallet)/wallet.css";
import "./proof.css";

export const metadata: Metadata = { title: "მტკიცებულება · Mandati" };

export default function ProofLayout({ children }: { children: ReactNode }) {
  return <Shell>{children}</Shell>;
}
