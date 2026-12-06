// Root layout: tokens (system fonts only, no downloads) and the real-vs-mock banner, so /control (L1) can bring its own chrome. The wallet UI lives in (wallet).
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { StackBanner } from "../components/StackBanner.tsx";
import "./globals.css";

export const metadata: Metadata = {
  title: "მანდატი · Mandati",
  description: "აგენტი ყიდულობს, ფულის კონტროლი თქვენ გრჩებათ.",
  icons: { icon: "/icons/icon-192.png", apple: "/icons/icon-192.png" },
};

export const viewport: Viewport = { themeColor: "#f6f5f1", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ka">
      <body>
        <StackBanner />
        {children}
      </body>
    </html>
  );
}
