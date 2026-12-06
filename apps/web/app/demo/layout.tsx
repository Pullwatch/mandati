import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Shell } from "../../components/Shell.tsx";
import "../(wallet)/wallet.css";
import "./demo.css";

export const metadata: Metadata = { title: "სამწუთიანი დემო · Mandati" };

export default function DemoLayout({ children }: { children: ReactNode }) {
  return <Shell>{children}</Shell>;
}
