import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Connexion",
};

export default function ConnexionLayout({ children }: { children: ReactNode }) {
  return children;
}
