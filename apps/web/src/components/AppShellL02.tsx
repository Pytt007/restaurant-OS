"use client";

import type { MeResponseData } from "@ros/contracts";
import { ActionButton, AppShell, NeutralBadge, type AppShellNavItem } from "@ros/ui";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";

const NAV_ITEMS: readonly AppShellNavItem[] = [
  { href: "/app/vue-ensemble", label: "Vue d’ensemble" },
  { href: "/app/calendrier", label: "Calendrier" },
  { href: "/app/reservations", label: "Réservations" },
  { href: "/app/salle", label: "Salle & tables" },
  { href: "/app/clients", label: "Clients" },
  { href: "/app/horaires", label: "Horaires & services" },
  { href: "/app/equipe", label: "Équipe & sièges" },
  { href: "/app/roles", label: "Rôles & permissions" },
  { href: "/app/notifications", label: "Notifications & rappels" },
  { href: "/app/rapports", label: "Rapports" },
  { href: "/app/audit", label: "Supervision & Audit" },
  { href: "/app/abonnement", label: "Abonnement" },
  { href: "/app/import", label: "Import données" },
  { href: "/app/export", label: "Export portabilité" },
  { href: "/app/transfert-propriete", label: "Transfert propriété" },
  { href: "/app", label: "Contexte & Sécurité" },
  { href: "/app/onboarding", label: "Nouvelle org / resto" },
] as const;

export interface AppShellL02Props {
  me: MeResponseData;
  children: ReactNode;
}

/**
 * Adaptateur Next.js mince autour du composant générique `@ros/ui` `AppShell` (P1).
 * Conserve exactement le rendu V0.4 et tous les imports existants.
 */
export function AppShellL02({ me, children }: AppShellL02Props) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);

  const activeRestaurant =
    me.restaurants.find((r) => r.id === me.activeRestaurantId) ?? null;

  const visibleNavItems: readonly AppShellNavItem[] = me.isSaasAdmin
    ? [...NAV_ITEMS, { href: "/app/admin/finance", label: "Admin Finance SaaS" }]
    : NAV_ITEMS;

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
    <AppShell
      brandName="Restaurant OS"
      brandBadge={
        activeRestaurant ? (
          <NeutralBadge>{activeRestaurant.currentPlanCode.toUpperCase()}</NeutralBadge>
        ) : (
          <NeutralBadge>Lot 2 (L02)</NeutralBadge>
        )
      }
      navItems={visibleNavItems}
      activeHref={pathname}
      renderNavLink={(item, isActive, className) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={isActive ? "page" : undefined}
          className={className}
        >
          {item.label}
        </Link>
      )}
      sidebarFooter={
        <>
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
        </>
      }
    >
      {children}
    </AppShell>
  );
}
