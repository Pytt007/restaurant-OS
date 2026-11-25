import { ROS_TOKENS_V04 } from "@ros/ui";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Restaurant OS — Socle Technique Lot 0",
  description:
    "Socle technique Lot 0 (Design System ClickUp V0.4, PWA responsive, sécurité multi-tenant).",
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: ROS_TOKENS_V04.brand.primary,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
