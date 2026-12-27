import { AppSectionClientShell } from "@/components/AppShellL02";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: {
    default: "Espace restaurateur — DJI'DÈDI",
    template: "%s — DJI'DÈDI",
  },
};

export default function AppSectionLayout({ children }: { children: ReactNode }) {
  return <AppSectionClientShell>{children}</AppSectionClientShell>;
}
