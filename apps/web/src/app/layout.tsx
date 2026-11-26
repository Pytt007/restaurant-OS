import { ROS_TOKENS_V04 } from "@ros/ui";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Restaurant OS — Réservations & gestion de salle",
    template: "%s — Restaurant OS",
  },
  description:
    "Plateforme de gestion de réservations en ligne, plan de salle, horaires et relation client pour restaurants.",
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
