// Root layout: fonts, tokens and the real-vs-mock banner, so /control (L1) can bring its own chrome. The wallet UI lives in (wallet).
import type { Metadata, Viewport } from "next";
import { Noto_Sans_Georgian, Noto_Serif_Georgian } from "next/font/google";
import type { ReactNode } from "react";
import { StackBanner } from "../components/StackBanner.tsx";
import "./globals.css";

const sans = Noto_Sans_Georgian({ subsets: ["georgian", "latin"], variable: "--font-sans", display: "swap" });
const serif = Noto_Serif_Georgian({ subsets: ["georgian", "latin"], variable: "--font-serif", display: "swap" });

export const metadata: Metadata = {
  title: "მანდატი · Mandati",
  description: "აგენტი ყიდულობს, ფულის კონტროლი თქვენ გრჩებათ.",
  icons: { icon: "/icons/icon-192.png", apple: "/icons/icon-192.png" },
};

export const viewport: Viewport = { themeColor: "#edf1f0", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ka" className={`${sans.variable} ${serif.variable}`}>
      <body>
        <StackBanner />
        {children}
      </body>
    </html>
  );
}
