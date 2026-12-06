import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Shell } from "../../components/Shell.tsx";
import "../(wallet)/wallet.css";
import "./versus.css";

export const metadata: Metadata = { title: "ნებადართული vs აკრძალული · Mandati" };

export default function VersusLayout({ children }: { children: ReactNode }) {
  return <Shell>{children}</Shell>;
}
