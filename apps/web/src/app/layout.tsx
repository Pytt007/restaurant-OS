import {
  PREFERENCES_INIT_SCRIPT,
  PreferencesProvider,
} from "@/components/PreferencesProvider";
import { ROS_TOKENS } from "@ros/ui";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "DJI'DÈDI — Réservations & gestion de salle",
    template: "%s — DJI'DÈDI",
  },
  description:
    "Plateforme de gestion de réservations en ligne, plan de salle, horaires et relation client pour restaurants.",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [{ url: "/icon.svg", type: "image/svg+xml" }],
    shortcut: "/icon.svg",
    apple: "/icon.svg",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: ROS_TOKENS.shell.bg,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr" data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: PREFERENCES_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">
        <PreferencesProvider>{children}</PreferencesProvider>
      </body>
    </html>
  );
}
