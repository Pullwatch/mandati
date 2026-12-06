import type { Metadata } from "next";
import type { ReactNode } from "react";
import "../(wallet)/wallet.css";
import "./attack-lab.css";

export const metadata: Metadata = { title: "შეტევის ლაბორატორია · Mandati" };

export default function AttackLabLayout({ children }: { children: ReactNode }) {
  return <div className="wallet lab">{children}</div>;
}
