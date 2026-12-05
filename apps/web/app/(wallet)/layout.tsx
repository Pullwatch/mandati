import type { ReactNode } from "react";
import { Shell } from "../../components/Shell.tsx";
import "./wallet.css";

export default function WalletLayout({ children }: { children: ReactNode }) {
  return <Shell>{children}</Shell>;
}
