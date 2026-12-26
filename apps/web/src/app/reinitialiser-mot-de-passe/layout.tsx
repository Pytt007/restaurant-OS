import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Nouveau mot de passe",
  robots: {
    index: false,
    follow: false,
  },
};

export default function ReinitialiserMotDePasseLayout({ children }: { children: ReactNode }) {
  return children;
}
