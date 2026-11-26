"use client";

import type { MeResponseData } from "@ros/contracts";
import { ActionButton, AppShell, NeutralBadge, type AppShellNavItem } from "@ros/ui";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

interface AppNavDefinition extends AppShellNavItem {
  readonly requiresRestaurant?: boolean;
  readonly requiresProOrPremium?: boolean;
  readonly requiresPremiumOrAdmin?: boolean;
  readonly requiresPrimaryOwner?: boolean;
  readonly requiresSaasAdmin?: boolean;
}

const NAV_DEFINITIONS: readonly AppNavDefinition[] = [
  { href: "/app/vue-ensemble", label: "Vue d’ensemble", section: "Exploitation", requiresRestaurant: true },
  { href: "/app/calendrier", label: "Calendrier", section: "Exploitation", requiresRestaurant: true },
  { href: "/app/reservations", label: "Réservations", section: "Exploitation", requiresRestaurant: true },
  { href: "/app/notifications", label: "Notifications & rappels", section: "Exploitation", requiresRestaurant: true },
  { href: "/app/salle", label: "Salle & tables", section: "Salle & clients", requiresRestaurant: true },
  { href: "/app/horaires", label: "Horaires & services", section: "Salle & clients", requiresRestaurant: true },
  { href: "/app/clients", label: "Clients", section: "Salle & clients", requiresRestaurant: true },
  {
    href: "/app/rapports",
    label: "Rapports",
    section: "Analyses & conformité",
    requiresRestaurant: true,
    requiresProOrPremium: true,
  },
  {
    href: "/app/audit",
    label: "Supervision & Audit",
    section: "Analyses & conformité",
    requiresPremiumOrAdmin: true,
  },
  { href: "/app/equipe", label: "Équipe & sièges", section: "Administration", requiresRestaurant: true },
  { href: "/app/roles", label: "Rôles & permissions", section: "Administration", requiresRestaurant: true },
  { href: "/app/abonnement", label: "Abonnement", section: "Administration", requiresRestaurant: true },
  {
    href: "/app/import",
    label: "Importer données",
    section: "Administration",
    requiresRestaurant: true,
    requiresPrimaryOwner: true,
  },
  {
    href: "/app/export",
    label: "Exporter données",
    section: "Administration",
    requiresRestaurant: true,
    requiresPrimaryOwner: true,
  },
  {
    href: "/app/transfert-propriete",
    label: "Transfert propriété",
    section: "Administration",
    requiresRestaurant: true,
  },
  { href: "/app", label: "Contexte & Sécurité", section: "Compte" },
  { href: "/app/onboarding", label: "Nouvel établissement", section: "Compte" },
  {
    href: "/app/admin/finance",
    label: "Admin Finance SaaS",
    section: "Super Admin SaaS",
    requiresSaasAdmin: true,
  },
] as const;

export interface AppShellL02Props {
  me: MeResponseData;
  children: ReactNode;
}

/**
 * Adaptateur Next.js mince autour du composant générique `@ros/ui` `AppShell` (P1).
 * Conserve le rendu ClickUp V0.4 et applique le filtrage de visibilité par formule et rôle.
 */
export function AppShellL02({ me, children }: AppShellL02Props) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);

  const activeRestaurant =
    me.restaurants.find((r) => r.id === me.activeRestaurantId) ?? null;

  // Titre de l'onglet navigateur cohérent par vue (FIX-07)
  useEffect(() => {
    const matched = NAV_DEFINITIONS.find((item) => item.href === pathname);
    const sectionTitle = matched?.label ?? "Espace restaurateur";
    document.title = activeRestaurant
      ? `${sectionTitle} — ${activeRestaurant.name} | Restaurant OS`
      : `${sectionTitle} — Restaurant OS`;
  }, [pathname, activeRestaurant]);

  const visibleNavItems: readonly AppShellNavItem[] = NAV_DEFINITIONS.filter((item) => {
    if (item.requiresSaasAdmin && !me.isSaasAdmin) return false;
    if (item.requiresRestaurant && !activeRestaurant) return false;
    if (item.requiresProOrPremium) {
      if (!activeRestaurant || activeRestaurant.currentPlanCode === "starter") return false;
    }
    if (item.requiresPremiumOrAdmin) {
      const hasPremium = activeRestaurant?.currentPlanCode === "premium";
      if (!hasPremium && !me.isSaasAdmin) return false;
    }
    if (item.requiresPrimaryOwner && !activeRestaurant?.isPrimaryOwner) {
      return false;
    }
    return true;
  }).map(({ href, label, section }) => ({ href, label, section }));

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
          <NeutralBadge>{me.isSaasAdmin ? "Admin SaaS" : "Espace pro"}</NeutralBadge>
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
