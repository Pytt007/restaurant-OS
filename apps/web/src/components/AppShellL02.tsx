"use client";

import { NavIcon } from "@/components/AppNavIcons";
import { BrandLogo } from "@/components/BrandLogo";
import { PreferenceControls, usePreferences } from "@/components/PreferencesProvider";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import {
  clearCachedMeSession,
  setCachedMeSession,
  useMeSession,
} from "@/hooks/useMeSession";
import { clearPendingInvitationToken } from "@/lib/invitation-client";
import { formatUnpublishedVenueNotice } from "@/lib/publication-status-copy";
import type { MeResponseData } from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  AppShell,
  Card,
  getActionButtonClassName,
  type AppShellNavItem,
} from "@ros/ui";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

const AppShellPersistenceContext = createContext<boolean>(false);

const INITIAL_LOADING_ME: MeResponseData = {
  user: {
    id: "",
    email: "",
    name: "DJI'",
    twoFactorEnabled: false,
  },
  organizations: [],
  restaurants: [],
  activeRestaurantId: null,
  isSaasAdmin: false,
};

interface AppNavDefinition extends AppShellNavItem {
  readonly labelEn: string;
  readonly sectionEn?: string;
  readonly iconName: string;
  readonly requiresRestaurant?: boolean;
  readonly requiresMultipleRestaurants?: boolean;
  readonly requiresProOrPremium?: boolean;
  readonly requiresPremiumOrAdmin?: boolean;
  readonly requiresPrimaryOwner?: boolean;
  readonly requiresOwnerOrTransferRecipient?: boolean;
  readonly requiresSaasAdmin?: boolean;
  readonly requiredAnyPermissions?: readonly string[];
}

const NAV_DEFINITIONS: readonly AppNavDefinition[] = [
  {
    href: "/app/service",
    label: "Service en direct",
    labelEn: "Live floor",
    section: "Au quotidien",
    sectionEn: "Daily operations",
    iconName: "bolt",
    requiresRestaurant: true,
    requiredAnyPermissions: ["reservation:read", "table:read", "dashboard:read"],
  },
  {
    href: "/app/reservations",
    label: "Réservations",
    labelEn: "Bookings",
    section: "Au quotidien",
    sectionEn: "Daily operations",
    iconName: "list",
    requiresRestaurant: true,
    requiredAnyPermissions: ["reservation:read"],
  },
  {
    href: "/app/calendrier",
    label: "Calendrier",
    labelEn: "Calendar",
    section: "Au quotidien",
    sectionEn: "Daily operations",
    iconName: "calendar",
    requiresRestaurant: true,
    requiredAnyPermissions: ["reservation:read"],
  },
  {
    href: "/app/liste-attente",
    label: "Liste d'attente",
    labelEn: "Waitlist",
    section: "Au quotidien",
    sectionEn: "Daily operations",
    iconName: "clock",
    requiresRestaurant: true,
    requiredAnyPermissions: ["reservation:read"],
  },
  {
    href: "/app/whatsapp-ia",
    label: "WhatsApp & Agent IA",
    labelEn: "WhatsApp & AI Agent",
    section: "Au quotidien",
    sectionEn: "Daily operations",
    iconName: "chat",
    requiresRestaurant: true,
    requiredAnyPermissions: ["reservation:read", "dashboard:read"],
  },
  {
    href: "/app/vue-ensemble",
    label: "Tableau de bord",
    labelEn: "Dashboard",
    section: "Au quotidien",
    sectionEn: "Daily operations",
    iconName: "grid",
    requiresRestaurant: true,
    requiredAnyPermissions: ["dashboard:read"],
  },
  {
    href: "/app/groupe",
    label: "Vue Groupe (Multi-lieux)",
    labelEn: "Group Overview",
    section: "Au quotidien",
    sectionEn: "Daily operations",
    iconName: "building",
    requiresRestaurant: true,
    requiresMultipleRestaurants: true,
    requiredAnyPermissions: ["dashboard:read", "report:read"],
  },
  {
    href: "/app/salle",
    label: "Salle & tables",
    labelEn: "Floor & tables",
    section: "Mon restaurant",
    sectionEn: "My restaurant",
    iconName: "table",
    requiresRestaurant: true,
    requiredAnyPermissions: ["table:read", "table:write", "zone:write"],
  },
  {
    href: "/app/carte",
    label: "Carte & Menu QR",
    labelEn: "Menu & QR",
    section: "Mon restaurant",
    sectionEn: "My restaurant",
    iconName: "menu",
    requiresRestaurant: true,
    requiredAnyPermissions: ["table:read", "table:write", "schedule:write", "dashboard:read"],
  },
  {
    href: "/app/horaires",
    label: "Horaires",
    labelEn: "Schedules",
    section: "Mon restaurant",
    sectionEn: "My restaurant",
    iconName: "clock",
    requiresRestaurant: true,
    requiredAnyPermissions: ["table:read", "schedule:write"],
  },
  {
    href: "/app/clients",
    label: "Clients",
    labelEn: "Guests",
    section: "Mon restaurant",
    sectionEn: "My restaurant",
    iconName: "users",
    requiresRestaurant: true,
    requiredAnyPermissions: ["customer:read"],
  },
  {
    href: "/app/evenements",
    label: "Événements & Billetterie",
    labelEn: "Events & Tickets",
    section: "Croissance & Avis",
    sectionEn: "Growth & Reviews",
    defaultSectionCollapsed: true,
    iconName: "ticket",
    requiresRestaurant: true,
    requiredAnyPermissions: ["reservation:read", "schedule:write", "dashboard:read"],
  },
  {
    href: "/app/day-pass",
    label: "Day-Pass & Carte CB",
    labelEn: "Day-Pass & Card Hold",
    section: "Croissance & Avis",
    sectionEn: "Growth & Reviews",
    defaultSectionCollapsed: true,
    iconName: "sun",
    requiresRestaurant: true,
    requiredAnyPermissions: ["reservation:read", "schedule:write", "dashboard:read"],
  },
  {
    href: "/app/campagnes",
    label: "Campagnes & SMS",
    labelEn: "Campaigns & SMS",
    section: "Croissance & Avis",
    sectionEn: "Growth & Reviews",
    defaultSectionCollapsed: true,
    iconName: "megaphone",
    requiresRestaurant: true,
    requiredAnyPermissions: ["customer:read", "customer:write", "dashboard:read"],
  },
  {
    href: "/app/avis",
    label: "Avis & Filtre IA",
    labelEn: "Reviews & AI Filter",
    section: "Croissance & Avis",
    sectionEn: "Growth & Reviews",
    defaultSectionCollapsed: true,
    iconName: "star",
    requiresRestaurant: true,
    requiredAnyPermissions: ["customer:read", "reservation:read", "dashboard:read"],
  },
  {
    href: "/app/notifications",
    label: "Rappels & emails",
    labelEn: "Reminders & emails",
    section: "Croissance & Avis",
    sectionEn: "Growth & Reviews",
    defaultSectionCollapsed: true,
    iconName: "bell",
    requiresRestaurant: true,
    requiredAnyPermissions: ["dashboard:read"],
  },
  {
    href: "/app/rapports",
    label: "Rapports",
    labelEn: "Reports",
    section: "Analyses",
    sectionEn: "Analytics",
    defaultSectionCollapsed: true,
    iconName: "chart",
    requiresRestaurant: true,
    requiresProOrPremium: true,
    requiredAnyPermissions: ["report:read"],
  },
  {
    href: "/app/audit",
    label: "Historique d’activité",
    labelEn: "Activity log",
    section: "Analyses",
    sectionEn: "Analytics",
    defaultSectionCollapsed: true,
    iconName: "shield",
    requiresPremiumOrAdmin: true,
    requiredAnyPermissions: ["audit:read"],
  },
  {
    href: "/app/equipe",
    label: "Mon équipe",
    labelEn: "My team",
    section: "Paramètres",
    sectionEn: "Settings",
    defaultSectionCollapsed: true,
    iconName: "team",
    requiresRestaurant: true,
    requiredAnyPermissions: ["member:read"],
  },
  {
    href: "/app/roles",
    label: "Rôles & accès",
    labelEn: "Roles & access",
    section: "Paramètres",
    sectionEn: "Settings",
    defaultSectionCollapsed: true,
    iconName: "key",
    requiresRestaurant: true,
    requiredAnyPermissions: ["role:read"],
  },
  {
    href: "/app/abonnement",
    label: "Abonnement",
    labelEn: "Subscription",
    section: "Paramètres",
    sectionEn: "Settings",
    defaultSectionCollapsed: true,
    iconName: "crown",
    requiresRestaurant: true,
    requiredAnyPermissions: ["billing:change", "member:read"],
  },
  {
    href: "/app/import",
    label: "Importer",
    labelEn: "Import",
    section: "Paramètres",
    sectionEn: "Settings",
    defaultSectionCollapsed: true,
    iconName: "upload",
    requiresRestaurant: true,
    requiresPrimaryOwner: true,
    requiredAnyPermissions: ["data:import"],
  },
  {
    href: "/app/export",
    label: "Exporter",
    labelEn: "Export",
    section: "Paramètres",
    sectionEn: "Settings",
    defaultSectionCollapsed: true,
    iconName: "download",
    requiresRestaurant: true,
    requiresPrimaryOwner: true,
    requiredAnyPermissions: ["data:export"],
  },
  {
    href: "/app/transfert-propriete",
    label: "Céder l’établissement",
    labelEn: "Transfer ownership",
    section: "Paramètres",
    sectionEn: "Settings",
    defaultSectionCollapsed: true,
    iconName: "transfer",
    requiresRestaurant: true,
    requiresOwnerOrTransferRecipient: true,
  },
  {
    href: "/app",
    label: "Profil & sécurité",
    labelEn: "Profile & security",
    section: "Mon compte",
    sectionEn: "My account",
    defaultSectionCollapsed: true,
    iconName: "settings",
  },
  {
    href: "/app/onboarding",
    label: "Ajouter un restaurant",
    labelEn: "Add a restaurant",
    section: "Mon compte",
    sectionEn: "My account",
    defaultSectionCollapsed: true,
    iconName: "plus",
  },
  {
    href: "/app/admin/finance",
    label: "Admin Finance SaaS",
    labelEn: "SaaS Finance Admin",
    section: "Super Admin SaaS",
    sectionEn: "SaaS Super Admin",
    iconName: "finance",
    requiresSaasAdmin: true,
  },
] as const;

const COMPACT_STORAGE_KEY = "ros_ui_compact";
const PRIVACY_STORAGE_KEY = "ros_ui_hide_values";
const SIDEBAR_COLLAPSED_STORAGE_KEY = "ros_ui_sidebar_collapsed";
export const TOGGLE_SIDEBAR_EVENT = "ros:toggle-sidebar";

function formatRoleLabel(
  roleCode: string | undefined,
  isSaasAdmin: boolean,
  locale: "fr" | "en",
): string {
  const isEn = locale === "en";
  switch (roleCode) {
    case "owner":
      return isEn ? "Owner" : "Propriétaire";
    case "manager":
      return "Manager";
    case "receptionist":
      return isEn ? "Receptionist" : "Réceptionniste";
    case "custom":
      return isEn ? "Custom role" : "Rôle personnalisé";
    default:
      return isSaasAdmin ? "Super Admin SaaS" : isEn ? "Staff member" : "Collaborateur";
  }
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "RO";
  return parts
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

function formatTodayInTimezone(timeZone: string, locale: "fr" | "en"): string {
  const intlLoc = locale === "en" ? "en-GB" : "fr-FR";
  try {
    return new Intl.DateTimeFormat(intlLoc, {
      timeZone,
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(new Date());
  } catch {
    return new Intl.DateTimeFormat(intlLoc, {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(new Date());
  }
}

export interface AppShellL02Props {
  me: MeResponseData;
  children: ReactNode;
}

/**
 * Shell client persistant monté une seule fois dans `apps/web/src/app/app/layout.tsx`.
 * Maintient la Sidebar et la Topbar parfaitement stables (zéro démontage DOM, zéro flash)
 * lors de toutes les navigations entre onglets `/app/*` (hors `/app/onboarding`).
 */
export function AppSectionClientShell({ children }: { children: ReactNode }) {
  const { me, loading, error, reload } = useMeSession();
  const isSessionLoading = loading && !me;
  const sessionLoadFailed = !loading && !me;

  return (
    <AppShellPersistenceContext.Provider value={true}>
      <AppShellL02Inner
        me={me ?? INITIAL_LOADING_ME}
        isSessionLoading={isSessionLoading}
      >
        {sessionLoadFailed ? (
          <Card className="mx-auto my-6 max-w-xl p-6">
            <AlertBanner
              variant="danger"
              title="Impossible de charger votre espace restaurateur"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  {error ??
                    "Le serveur est temporairement indisponible. Veuillez réessayer dans quelques secondes."}
                </span>
                <ActionButton
                  variant="secondary"
                  onClick={() => void reload({ force: true })}
                >
                  Réessayer
                </ActionButton>
              </div>
            </AlertBanner>
          </Card>
        ) : (
          children
        )}
      </AppShellL02Inner>
    </AppShellPersistenceContext.Provider>
  );
}

/**
 * Adaptateur Next.js mince autour du composant générique `@ros/ui` `AppShell`.
 * Lorsqu'il est déjà encapsulé dans `AppSectionClientShell` (`app/layout.tsx`),
 * synchronise `me` avec le cache de session partagé et restitue directement `{children}`
 * sans remonter la barre latérale ni la topbar.
 */
export function AppShellL02({ me, children }: AppShellL02Props) {
  const isPersistedInLayout = useContext(AppShellPersistenceContext);

  useEffect(() => {
    if (me && me.user.id) {
      setCachedMeSession(me);
    }
  }, [me]);

  if (isPersistedInLayout) {
    return <>{children}</>;
  }

  return <AppShellL02Inner me={me}>{children}</AppShellL02Inner>;
}

function AppShellL02Inner({
  me,
  children,
  isSessionLoading = false,
}: AppShellL02Props & { isSessionLoading?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const { theme, toggleTheme, locale, toggleLocale } = usePreferences();
  const [loggingOut, setLoggingOut] = useState(false);
  const [globalSearch, setGlobalSearch] = useState("");
  const [openPopover, setOpenPopover] = useState<"notifications" | "profile" | null>(null);
  const [compactMode, setCompactMode] = useState(false);
  const [hideSensitive, setHideSensitive] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const popoverRootRef = useRef<HTMLDivElement | null>(null);

  const activeRestaurant =
    me.restaurants.find((r) => r.id === me.activeRestaurantId) ?? null;

  const activeTimezone = activeRestaurant?.timezone ?? "Africa/Abidjan";
  const todayFormatted = useMemo(
    () => formatTodayInTimezone(activeTimezone, locale),
    [activeTimezone, locale],
  );
  const userInitials = useMemo(() => getInitials(me.user.name), [me.user.name]);
  const roleLabel = formatRoleLabel(activeRestaurant?.roleCode, me.isSaasAdmin, locale);

  // Titre de l'onglet navigateur cohérent par vue (FIX-07) — attend la résolution de session pour éviter tout flash
  useEffect(() => {
    if (isSessionLoading) return;
    const matched = NAV_DEFINITIONS.find((item) => item.href === pathname);
    const sectionTitle = matched
      ? locale === "en"
        ? matched.labelEn
        : matched.label
      : locale === "en"
        ? "Restaurant workspace"
        : "Espace restaurateur";
    document.title = activeRestaurant
      ? `${sectionTitle} — ${activeRestaurant.name} | DJI'`
      : `${sectionTitle} — DJI'`;
  }, [pathname, activeRestaurant, locale, isSessionLoading]);

  // Synchronisation des préférences d'affichage locales (purement visuelles, localStorage)
  useEffect(() => {
    try {
      const savedCompact = window.localStorage.getItem(COMPACT_STORAGE_KEY) === "1";
      const savedHide = window.localStorage.getItem(PRIVACY_STORAGE_KEY) === "1";
      const savedSidebar = window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "1";
      setCompactMode(savedCompact);
      setHideSensitive(savedHide);
      setSidebarCollapsed(savedSidebar);
      document.body.classList.toggle("ros-compact", savedCompact);
      document.body.classList.toggle("ros-hide-values", savedHide);
    } catch {
      // Ignore si stockage bloqué
    }
  }, []);

  const toggleSidebarCollapsed = useMemo(
    () => () => {
      setSidebarCollapsed((prev) => {
        const next = !prev;
        try {
          window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, next ? "1" : "0");
        } catch {
          // Ignore
        }
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    function onToggleSidebar() {
      toggleSidebarCollapsed();
    }
    window.addEventListener(TOGGLE_SIDEBAR_EVENT, onToggleSidebar);
    return () => window.removeEventListener(TOGGLE_SIDEBAR_EVENT, onToggleSidebar);
  }, [toggleSidebarCollapsed]);

  function toggleCompactMode() {
    setCompactMode((prev) => {
      const next = !prev;
      document.body.classList.toggle("ros-compact", next);
      try {
        window.localStorage.setItem(COMPACT_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore
      }
      return next;
    });
  }

  function toggleHideSensitive() {
    setHideSensitive((prev) => {
      const next = !prev;
      document.body.classList.toggle("ros-hide-values", next);
      try {
        window.localStorage.setItem(PRIVACY_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore
      }
      return next;
    });
  }

  // Raccourci clavier `/` pour la recherche globale + Escape / clic extérieur pour les popovers
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpenPopover(null);
      }
      if (
        e.key === "/" &&
        activeRestaurant &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !(e.target instanceof HTMLSelectElement)
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    }
    function onClickOutside(e: MouseEvent) {
      if (
        openPopover &&
        popoverRootRef.current &&
        !popoverRootRef.current.contains(e.target as Node)
      ) {
        setOpenPopover(null);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onClickOutside);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onClickOutside);
    };
  }, [openPopover, activeRestaurant]);

  // Ferme les popovers à chaque navigation
  useEffect(() => {
    setOpenPopover(null);
  }, [pathname]);

  const activePermissions = useMemo(
    () => new Set(activeRestaurant?.permissions ?? []),
    [activeRestaurant?.permissions],
  );
  const hasResolvedPermissions = activePermissions.size > 0;

  const visibleNavItems: readonly AppShellNavItem[] = NAV_DEFINITIONS.filter((item) => {
    if (item.requiresSaasAdmin && !me.isSaasAdmin) return false;
    if (item.requiresRestaurant && !activeRestaurant) return false;
    if (
      item.requiresMultipleRestaurants &&
      me.restaurants.length < 2 &&
      !me.isSaasAdmin &&
      pathname !== item.href
    ) {
      return false;
    }
    if (item.requiresProOrPremium) {
      if (!activeRestaurant || activeRestaurant.currentPlanCode === "starter") return false;
    }
    if (item.requiresPremiumOrAdmin) {
      if (me.isSaasAdmin) return true;
      const hasPremium = activeRestaurant?.currentPlanCode === "premium";
      if (!hasPremium) return false;
      if (
        hasResolvedPermissions &&
        item.requiredAnyPermissions &&
        !item.requiredAnyPermissions.some((p) => activePermissions.has(p))
      ) {
        return false;
      }
      return true;
    }
    if (item.requiresPrimaryOwner && !activeRestaurant?.isPrimaryOwner) {
      return false;
    }
    if (
      item.requiresOwnerOrTransferRecipient &&
      !activeRestaurant?.isPrimaryOwner &&
      !activeRestaurant?.hasPendingOwnershipTransfer
    ) {
      return false;
    }
    if (
      item.requiredAnyPermissions &&
      activeRestaurant &&
      hasResolvedPermissions &&
      !item.requiredAnyPermissions.some((p) => activePermissions.has(p))
    ) {
      return false;
    }
    return true;
  }).map(({ href, label, labelEn, section, sectionEn, iconName, defaultSectionCollapsed }) => ({
    href,
    label: locale === "en" ? labelEn : label,
    section: locale === "en" ? (sectionEn ?? section) : section,
    icon: <NavIcon name={iconName} className="h-4 w-4" />,
    defaultSectionCollapsed,
  }));

  function handleGlobalSearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const q = globalSearch.trim();
    if (!activeRestaurant) return;
    const targetUrl = q
      ? `/app/reservations?search=${encodeURIComponent(q)}`
      : "/app/reservations";
    router.push(targetUrl);
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      clearPendingInvitationToken();
      clearCachedMeSession();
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

  const canManageBilling = activeRestaurant
    ? hasResolvedPermissions
      ? activePermissions.has("billing:change")
      : activeRestaurant.isPrimaryOwner
    : false;
  const showPlanPromo =
    Boolean(activeRestaurant) &&
    activeRestaurant?.currentPlanCode !== "premium" &&
    canManageBilling;

  return (
    <AppShell
      brandLogo={
        <Link href="/app/vue-ensemble" aria-label="DJI' — Tableau de bord" className="inline-flex items-center py-0.5">
          <BrandLogo variant="full" tone="light" height={24} />
        </Link>
      }
      brandName="DJI'"
      brandSubtitle=""
      brandBadge={
        <div className="flex items-center gap-2">
          {isSessionLoading ? (
            <div className="flex items-center gap-2" aria-hidden="true">
              <span className="h-5 w-5 animate-pulse rounded-full bg-white/12" />
              <span className="h-4 w-24 animate-pulse rounded-full bg-white/10" />
            </div>
          ) : activeRestaurant ? (
            <>
              <RestaurantAvatar
                name={activeRestaurant.name}
                logoUrl={activeRestaurant.logoUrl}
                size="xs"
              />
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center rounded-full border border-[#FF8604]/35 bg-[#FF8604]/12 px-2 py-0.5 text-[10px] font-bold tracking-wider text-[var(--ros-brand-gold)] uppercase">
                  {activeRestaurant.currentPlanCode}
                </span>
                <span className="max-w-[115px] truncate text-xs font-medium text-[#D4D4D8]">
                  {activeRestaurant.name}
                </span>
              </div>
            </>
          ) : (
            <span className="inline-flex items-center rounded-full border border-white/15 bg-white/[0.08] px-2.5 py-0.5 text-[10px] font-bold tracking-wider text-[#E4E4E7] uppercase">
              {me.isSaasAdmin ? "Admin SaaS" : "Aucun lieu actif"}
            </span>
          )}
        </div>
      }
      navItems={visibleNavItems}
      activeHref={pathname}
      sidebarCollapsed={sidebarCollapsed}
      onToggleSidebarCollapsed={toggleSidebarCollapsed}
      sidebarToggleLabels={{
        collapse:
          locale === "en"
            ? "Full-screen mode (hide sidebar)"
            : "Mode plein écran (masquer le menu)",
        expand: locale === "en" ? "Show menu" : "Afficher le menu",
      }}
      renderNavLink={(item, isActive, className) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={isActive ? "page" : undefined}
          className={className}
        >
          {item.icon ? (
            <span
              className={`transition-transform duration-150 motion-safe:group-hover:translate-x-[1.5px] ${
                isActive ? "drop-shadow-[0_0_6px_rgba(255,134,4,0.45)]" : "opacity-80"
              }`}
            >
              {item.icon}
            </span>
          ) : null}
          <span className="truncate">{item.label}</span>
          {item.badge ?? null}
        </Link>
      )}
      topbarLeft={
        isSessionLoading ? (
          <div
            aria-hidden="true"
            className="h-10 w-64 max-w-full animate-pulse rounded-[9px] bg-white/[0.06]"
          />
        ) : activeRestaurant ? (
          <form onSubmit={handleGlobalSearchSubmit} className="w-full max-w-[380px]">
            <label className="flex h-10 w-full items-center gap-2 rounded-[9px] border border-white/[0.07] bg-[var(--ros-shell-surface)] px-3 text-xs text-[#E4E4E7] focus-within:border-[var(--ros-brand-accent)]/60">
              <NavIcon name="search" className="h-3.5 w-3.5 text-[#A0A0A6]" />
              <input
                ref={searchInputRef}
                type="search"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder={
                  locale === "en"
                    ? "Search a booking or guest…"
                    : "Rechercher une réservation, un client…"
                }
                aria-label={
                  locale === "en"
                    ? "Search a booking or guest"
                    : "Rechercher une réservation ou un client"
                }
                className="h-full min-h-[38px] w-full min-w-0 border-0 bg-transparent py-2 text-xs text-[#F4F4F5] outline-none placeholder:text-[#84848D]"
              />
              <kbd className="hidden rounded border border-white/15 px-1.5 py-0.5 font-mono text-[10px] text-[#9A9AA3] sm:inline-block">
                /
              </kbd>
            </label>
          </form>
        ) : (
          <span className="text-xs font-semibold text-[#D4D4D8]">
            {me.isSaasAdmin ? "Super Administration DJI'" : "Configuration de votre espace"}
          </span>
        )
      }
      topbarRight={
        <div ref={popoverRootRef} className="flex items-center gap-2 sm:gap-2.5">
          {/* Date réelle dans le fuseau IANA du restaurant actif */}
          <div
            className="hidden items-center gap-2 rounded-[8px] border border-white/[0.07] bg-[var(--ros-shell-surface)] px-3 py-1.5 text-xs text-[#D4D4D8] xl:flex"
            title={`Fuseau horaire : ${activeTimezone}`}
          >
            <NavIcon name="calendar" className="h-3.5 w-3.5 text-[var(--ros-brand-gold)]" />
            <span className="capitalize whitespace-nowrap">{todayFormatted}</span>
          </div>

          <PreferenceControls tone="dark" />

          {/* Popover Notifications & raccourcis */}
          {activeRestaurant ? (
            <div className="relative">
              <button
                type="button"
                aria-label="Ouvrir le panneau notifications et raccourcis"
                aria-expanded={openPopover === "notifications"}
                aria-controls="ros-topbar-notifications"
                onClick={() =>
                  setOpenPopover((prev) => (prev === "notifications" ? null : "notifications"))
                }
                className="relative inline-flex h-9 w-9 items-center justify-center rounded-[9px] border border-white/[0.07] bg-[var(--ros-shell-surface)] text-[#D4D4D8] transition-[background-color,color,transform] duration-150 hover:bg-white/10 hover:text-white active:scale-[0.96]"
              >
                <NavIcon name="bell" className="h-4 w-4" />
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 right-2 h-1.5 w-1.5 rounded-full bg-[var(--ros-brand-accent)]"
                />
              </button>

              {openPopover === "notifications" ? (
                <section
                  id="ros-topbar-notifications"
                  aria-label="Raccourcis notifications"
                  className="ros-anim-popover fixed top-[72px] right-4 z-40 w-[min(300px,calc(100vw-32px))] rounded-[14px] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-4 text-[var(--ros-ink)] shadow-2xl sm:absolute sm:top-11 sm:right-0"
                >
                  <h2 className="text-sm font-bold text-[var(--ros-ink)]">
                    {locale === "en" ? "Notifications overview" : "Suivi des notifications"}
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                    {locale === "en" ? "Active venue:" : "Établissement actif :"}{" "}
                    <strong>{activeRestaurant.name}</strong> ({activeTimezone}).
                  </p>
                  <div className="mt-3 flex flex-col gap-2 border-t border-[var(--ros-border)] pt-3">
                    <Link
                      href="/app/notifications"
                      className="flex min-h-[38px] items-center justify-between rounded-[9px] bg-[var(--ros-bg)] px-3 py-2 text-xs font-semibold text-[var(--ros-ink)] hover:opacity-85"
                    >
                      <span>
                        {locale === "en"
                          ? "Notification queue & reminders"
                          : "File des notifications & rappels"}
                      </span>
                      <span aria-hidden="true">→</span>
                    </Link>
                    <Link
                      href="/app/reservations?state=pending"
                      className="flex min-h-[38px] items-center justify-between rounded-[9px] bg-[var(--ros-bg)] px-3 py-2 text-xs font-semibold text-[var(--ros-ink)] hover:opacity-85"
                    >
                      <span>
                        {locale === "en" ? "Pending requests" : "Demandes en attente"}
                      </span>
                      <span aria-hidden="true">→</span>
                    </Link>
                  </div>
                </section>
              ) : null}
            </div>
          ) : null}

          {/* Popover Profil réel + préférences locales d'affichage + Déconnexion */}
          <div className="relative">
            {isSessionLoading ? (
              <div
                aria-label={locale === "en" ? "Loading account" : "Chargement du compte"}
                className="flex min-h-[40px] items-center gap-2 px-1.5 py-1"
              >
                <span className="h-8 w-8 shrink-0 animate-pulse rounded-full bg-white/12" />
                <span className="hidden space-y-1.5 sm:block">
                  <span className="block h-3 w-24 animate-pulse rounded bg-white/12" />
                  <span className="block h-2.5 w-16 animate-pulse rounded bg-white/8" />
                </span>
              </div>
            ) : (
              <button
                type="button"
                aria-label="Ouvrir le menu profil et préférences"
                aria-expanded={openPopover === "profile"}
                aria-controls="ros-topbar-profile"
                onClick={() => setOpenPopover((prev) => (prev === "profile" ? null : "profile"))}
                className="flex min-h-[40px] items-center gap-2 rounded-[10px] px-1.5 py-1 text-left transition-[background-color,transform] duration-150 hover:bg-white/[0.06] active:scale-[0.98]"
              >
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#E7DDD1] text-xs font-bold text-[#443825]">
                  {userInitials}
                </span>
                <span className="hidden min-w-0 sm:block">
                  <strong className="block max-w-[125px] truncate text-xs font-semibold text-[#F4F4F5]">
                    {me.user.name}
                  </strong>
                  <small className="block max-w-[125px] truncate text-[10px] text-[#A0A0A8]">
                    {roleLabel}
                  </small>
                </span>
                <NavIcon
                  name="chevron"
                  className={`hidden h-3.5 w-3.5 text-[#A0A0A8] transition-transform duration-150 sm:block ${
                    openPopover === "profile" ? "rotate-180" : ""
                  }`}
                />
              </button>
            )}

            {openPopover === "profile" ? (
              <div
                id="ros-topbar-profile"
                className="ros-anim-popover fixed top-[72px] right-4 z-40 w-[min(280px,calc(100vw-32px))] rounded-[14px] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-4 text-[var(--ros-ink)] shadow-2xl sm:absolute sm:top-11 sm:right-0"
              >
                <div className="border-b border-[var(--ros-border)] pb-3">
                  <p className="truncate text-sm font-bold text-[var(--ros-ink)]">{me.user.name}</p>
                  <p className="truncate text-xs text-[var(--ros-text-muted)]">{me.user.email}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <span className="inline-flex rounded-full bg-[var(--ros-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ros-ink)]">
                      {roleLabel}
                    </span>
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        me.user.twoFactorEnabled
                          ? "bg-[var(--ros-success-bg)] text-[var(--ros-success)]"
                          : "bg-[var(--ros-pending-bg)] text-[var(--ros-pending)]"
                      }`}
                    >
                      {me.user.twoFactorEnabled ? "2FA activé" : "2FA inactif"}
                    </span>
                  </div>
                </div>

                {/* Préférences d'affichage purement visuelles (localStorage) */}
                <div className="space-y-2.5 border-b border-[var(--ros-border)] py-3">
                  <p className="text-[10px] font-bold tracking-wider text-[var(--ros-text-muted)] uppercase">
                    {locale === "en" ? "Display & language" : "Affichage & langue"}
                  </p>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[var(--ros-ink)]">
                      {locale === "en" ? "Dark mode" : "Mode sombre"}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={theme === "dark"}
                      aria-label={locale === "en" ? "Toggle dark mode" : "Activer le mode sombre"}
                      onClick={toggleTheme}
                      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                        theme === "dark" ? "bg-[var(--ros-brand-accent)]" : "bg-[#D4D4D8]"
                      }`}
                    >
                      <span
                        className={`block h-4 w-4 translate-y-[2px] rounded-full bg-white shadow-xs transition-transform ${
                          theme === "dark" ? "translate-x-[18px]" : "translate-x-[2px]"
                        }`}
                      />
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[var(--ros-ink)]">
                      {locale === "en" ? "Language" : "Langue"}
                    </span>
                    <button
                      type="button"
                      onClick={toggleLocale}
                      className="rounded-full border border-[var(--ros-border)] bg-[var(--ros-bg)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--ros-ink)] hover:border-[var(--ros-brand-primary)]"
                    >
                      {locale === "en" ? "English (EN)" : "Français (FR)"}
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[var(--ros-ink)]">
                      {locale === "en" ? "Compact view" : "Affichage compact"}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={compactMode}
                      aria-label="Activer l'affichage compact"
                      onClick={toggleCompactMode}
                      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                        compactMode ? "bg-[var(--ros-brand-accent)]" : "bg-[#D4D4D8]"
                      }`}
                    >
                      <span
                        className={`block h-4 w-4 translate-y-[2px] rounded-full bg-white shadow-xs transition-transform ${
                          compactMode ? "translate-x-[18px]" : "translate-x-[2px]"
                        }`}
                      />
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[var(--ros-ink)]">
                      Masquer valeurs sensibles
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={hideSensitive}
                      aria-label="Masquer les valeurs sensibles à l'écran"
                      onClick={toggleHideSensitive}
                      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                        hideSensitive ? "bg-[var(--ros-brand-accent)]" : "bg-[#D4D4D8]"
                      }`}
                    >
                      <span
                        className={`block h-4 w-4 translate-y-[2px] rounded-full bg-white shadow-xs transition-transform ${
                          hideSensitive ? "translate-x-[18px]" : "translate-x-[2px]"
                        }`}
                      />
                    </button>
                  </div>
                </div>

                <div className="flex flex-col gap-1 pt-2.5">
                  <Link
                    href="/app"
                    className="flex min-h-[36px] items-center justify-between rounded-[8px] px-2.5 py-1.5 text-xs font-semibold text-[var(--ros-ink)] hover:bg-[var(--ros-bg)]"
                  >
                    <span>
                      {locale === "en" ? "Profile & security" : "Contexte & Sécurité"}
                    </span>
                    <span aria-hidden="true">→</span>
                  </Link>
                  <ActionButton
                    variant="secondary"
                    onClick={handleLogout}
                    disabled={loggingOut}
                    className="mt-2 w-full"
                  >
                    {loggingOut
                      ? locale === "en"
                        ? "Signing out..."
                        : "Déconnexion..."
                      : locale === "en"
                        ? "Sign out"
                        : "Déconnexion"}
                  </ActionButton>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      }
      sidebarPromo={
        showPlanPromo ? (
          <div className="rounded-[14px] border border-white/[0.06] bg-gradient-to-br from-[#282826] to-[#1B1B1B] p-3.5">
            <NavIcon name="crown" className="h-5 w-5 text-[var(--ros-brand-accent)]" />
            <strong className="mt-2 block text-xs font-bold text-[#F4F4F5]">
              {locale === "en" ? "Plan" : "Formule"}{" "}
              {activeRestaurant?.currentPlanCode.toUpperCase()}
            </strong>
            <p className="mt-1 text-[11px] leading-relaxed text-[#A1A1AA]">
              {locale === "en"
                ? "Review your quotas, 2D floor plan options, and available plans."
                : "Consultez vos quotas, options salle 2D et formules disponibles."}
            </p>
            <Link
              href="/app/abonnement"
              className="mt-3 flex min-h-[34px] w-full items-center justify-between rounded-full bg-[var(--ros-brand-accent)] px-3 py-1.5 text-[11px] font-bold text-[#140B02] transition-colors hover:bg-[var(--ros-brand-gold)]"
            >
              <span>{locale === "en" ? "Manage subscription" : "Gérer l'abonnement"}</span>
              <NavIcon name="arrow" className="h-3.5 w-3.5" />
            </Link>
          </div>
        ) : undefined
      }
      sidebarFooter={
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-[#7A7A84] uppercase">
              <span
                aria-hidden="true"
                className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--ros-brand-accent)]"
              />
              DJI&apos;
            </span>
            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              className="text-[11px] font-semibold text-[#A8A8AD] underline hover:text-white disabled:opacity-50"
            >
              {loggingOut ? "..." : locale === "en" ? "Sign out" : "Déconnexion"}
            </button>
          </div>
        </div>
      }
      workspaceFooter={
        <>
          <span className="inline-flex items-center gap-2">
            <span
              aria-hidden="true"
              className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--ros-brand-accent)]"
            />
            {isSessionLoading ? (
              <span
                aria-hidden="true"
                className="inline-block h-3.5 w-48 animate-pulse rounded bg-[var(--ros-border)]"
              />
            ) : activeRestaurant ? (
              `${activeRestaurant.name} · ${activeRestaurant.timezone} · Formule ${activeRestaurant.currentPlanCode.toUpperCase()}`
            ) : (
              "DJI' · Espace sécurisé"
            )}
          </span>
          <Link
            href="/app"
            className="inline-flex min-h-[38px] items-center font-semibold text-[var(--ros-text-muted)] hover:text-[var(--ros-brand-primary)]"
          >
            Contexte &amp; sécurité ↗
          </Link>
        </>
      }
    >
      {!isSessionLoading &&
      activeRestaurant &&
      activeRestaurant.status !== "active" &&
      pathname !== "/app/onboarding" ? (
        <div className="mb-4">
          {(() => {
            const notice = formatUnpublishedVenueNotice({
              status: activeRestaurant.status,
              locale,
            });
            return (
              <AlertBanner
                variant={activeRestaurant.status === "suspended" ? "danger" : "pending"}
                title={notice.title}
              >
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <span>{notice.message}</span>
                  <div className="flex flex-wrap items-center gap-2">
                    {activeRestaurant.status === "draft" ? (
                      <>
                        {pathname !== "/app/horaires" ? (
                          <Link
                            href="/app/horaires"
                            className={getActionButtonClassName("secondary")}
                          >
                            {locale === "en" ? "Schedules" : "Horaires"}
                          </Link>
                        ) : null}
                        {pathname !== "/app/abonnement" ? (
                          <Link
                            href="/app/abonnement"
                            className={getActionButtonClassName("primary")}
                          >
                            {locale === "en" ? "Activate" : "Activer"}
                          </Link>
                        ) : null}
                      </>
                    ) : pathname !== "/app/abonnement" ? (
                      <Link
                        href="/app/abonnement"
                        className={getActionButtonClassName("primary")}
                      >
                        {locale === "en" ? "Subscription" : "Abonnement"}
                      </Link>
                    ) : null}
                    <Link
                      href={`/r/${encodeURIComponent(activeRestaurant.slug)}`}
                      className={getActionButtonClassName("secondary")}
                    >
                      {locale === "en" ? "Preview booking ↗" : "Aperçu réservation ↗"}
                    </Link>
                    <Link
                      href={`/r/${encodeURIComponent(activeRestaurant.slug)}/carte`}
                      className={getActionButtonClassName("secondary")}
                    >
                      {locale === "en" ? "Preview menu ↗" : "Aperçu carte ↗"}
                    </Link>
                  </div>
                </div>
              </AlertBanner>
            );
          })()}
        </div>
      ) : null}
      {children}
    </AppShell>
  );
}
