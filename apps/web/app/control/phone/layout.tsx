// L1 phone concept (Demo Bank). Own chrome and dark theme; only the root layout (fonts) is inherited.
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./phone.css";

export const metadata: Metadata = { title: "Demo Bank · Concept demo" };

// No pinch or double-tap zoom: the frame is a fixed phone screen.
export const viewport: Viewport = {
  themeColor: "#07080a",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

export default function PhoneLayout({ children }: { children: ReactNode }) {
  return children;
}
