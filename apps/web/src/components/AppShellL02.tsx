"use client";

import type { MeResponseData } from "@ros/contracts";
import { ActionButton, NeutralBadge } from "@ros/ui";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";

const NAV_ITEMS = [
  { href: "/app", label: "Contexte & Sécurité" },
  { href: "/app/horaires", label: "Horaires & services" },
  { href: "/app/salle", label: "Salle & tables" },
  { href: "/app/reservations", label: "Moteur réservations" },
  { href: "/app/equipe", label: "Équipe & sièges" },
  { href: "/app/roles", label: "Rôles & permissions" },
  { href: "/app/transfert-propriete", label: "Transfert propriété" },
  { href: "/app/onboarding", label: "Nouvelle org / resto" },
] as const;

export interface AppShellL02Props {
  me: MeResponseData;
  children: ReactNode;
}

/**
 * AppShell consolidé V0.4 (DESIGN_SYSTEM_FIGE_V0_4.md §3 & §4) :
 * - Sidebar fixe desktop (>= 1024px)
 * - Barre horizontale défilante sur tablette & mobile (< 1024px, 0 overflow à 360px)
 */
export function AppShellL02({ me, children }: AppShellL02Props) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);

  const activeRestaurant =
    me.restaurants.find((r) => r.id === me.activeRestaurantId) ?? null;

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({ type: "ROS_CLEAR_CACHE" });
      }
      router.push("/connexion");
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--ros-bg)] lg:grid lg:grid-cols-[248px_1fr]">
      <aside className="border-b border-[var(--ros-border)] bg-[var(--ros-surface)] p-4 lg:flex lg:min-h-screen lg:flex-col lg:border-r lg:border-b-0">
        <div className="flex items-center justify-between gap-2 lg:flex-col lg:items-start">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[var(--ros-brand-primary)]" />
            <span className="text-base font-semibold text-[var(--ros-ink)]">Restaurant OS</span>
          </div>
          {activeRestaurant ? (
            <NeutralBadge>{activeRestaurant.currentPlanCode.toUpperCase()}</NeutralBadge>
          ) : (
            <NeutralBadge>Lot 2 (L02)</NeutralBadge>
          )}
        </div>

        <nav
          aria-label="Navigation principale"
          className="mt-4 flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={`whitespace-nowrap rounded-[11px] px-3 py-2 text-sm font-medium transition-colors duration-150 ${
                  isActive
                    ? "bg-[var(--ros-neutral-badge-bg)] text-[var(--ros-neutral-badge-text)]"
                    : "text-[var(--ros-text-muted)] hover:bg-[var(--ros-bg)] hover:text-[var(--ros-ink)]"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="mt-4 border-t border-[var(--ros-border)] pt-4 lg:mt-auto">
          {activeRestaurant ? (
            <p className="mb-2 truncate text-xs font-medium text-[var(--ros-ink)]">
              {activeRestaurant.name}
            </p>
          ) : null}
          <p className="truncate text-xs font-medium text-[var(--ros-ink)]">{me.user.name}</p>
          <p className="truncate text-xs text-[var(--ros-text-muted)]">{me.user.email}</p>
          <ActionButton
            variant="secondary"
            onClick={handleLogout}
            disabled={loggingOut}
            className="mt-3 w-full"
          >
            {loggingOut ? "Déconnexion..." : "Déconnexion"}
          </ActionButton>
        </div>
      </aside>

      <main className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-6 p-4 sm:p-6">
        {children}
      </main>
    </div>
  );
}
