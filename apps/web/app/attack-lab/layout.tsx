import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Shell } from "../../components/Shell.tsx";
import "../(wallet)/wallet.css";
import "./attack-lab.css";

export const metadata: Metadata = { title: "შეტევის ლაბორატორია · Mandati" };

export default function AttackLabLayout({ children }: { children: ReactNode }) {
  return <Shell><div className="lab">{children}</div></Shell>;
}
