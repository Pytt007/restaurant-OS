import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Vérification d'adresse e-mail",
  robots: {
    index: false,
    follow: false,
  },
};

export default function VerifierEmailLayout({ children }: { children: ReactNode }) {
  return children;
}
