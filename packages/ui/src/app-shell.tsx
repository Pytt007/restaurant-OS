"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

export interface AppShellNavItem {
  readonly href: string;
  readonly label: string;
  readonly section?: string | undefined;
  readonly icon?: ReactNode | undefined;
  readonly badge?: ReactNode | undefined;
  readonly defaultSectionCollapsed?: boolean | undefined;
}

export interface AppShellProps {
  brandLogo?: ReactNode;
  brandName?: string;
  brandSubtitle?: string;
  brandBadge?: ReactNode;
  navItems: readonly AppShellNavItem[];
  activeHref: string;
  renderNavLink: (item: AppShellNavItem, isActive: boolean, className: string) => ReactNode;
  topbarLeft?: ReactNode;
  topbarRight?: ReactNode;
  sidebarPromo?: ReactNode;
  sidebarFooter?: ReactNode;
  workspaceFooter?: ReactNode;
  sidebarCollapsed?: boolean | undefined;
  onToggleSidebarCollapsed?: (() => void) | undefined;
  sidebarToggleLabels?:
    | {
        readonly collapse: string;
        readonly expand: string;
      }
    | undefined;
  children: ReactNode;
}

interface NavSectionGroup {
  readonly title: string | null;
  readonly defaultCollapsed: boolean;
  readonly items: readonly AppShellNavItem[];
}

function groupNavItems(items: readonly AppShellNavItem[]): readonly NavSectionGroup[] {
  const groups: Array<{
    title: string | null;
    defaultCollapsed: boolean;
    items: AppShellNavItem[];
  }> = [];
  for (const item of items) {
    const title = item.section ?? null;
    const last = groups[groups.length - 1];
    if (last && last.title === title) {
      last.items.push(item);
      if (item.defaultSectionCollapsed) {
        last.defaultCollapsed = true;
      }
    } else {
      groups.push({
        title,
        defaultCollapsed: Boolean(item.defaultSectionCollapsed),
        items: [item],
      });
    }
  }
  return groups;
}

function renderFallbackWordmark(brandName: string) {
  if (brandName.trim().toUpperCase() === "DJI'") {
    return (
      <>
        DJI<span className="text-[var(--ros-brand-accent)]">&apos;</span>
      </>
    );
  }
  return brandName;
}

/**
 * AppShell Obsidian & Ambre découplé du routeur Next.js :
 * - Desktop (>= 1024px) : barre latérale sombre structurée en pôles métier repliables + mode Plein Écran Salle (sidebar rétractable en 1 clic).
 * - Tablette & smartphone (< 1024px) : topbar compacte + bouton Menu ouvrant un tiroir accessible.
 */
export function AppShell({
  brandLogo,
  brandName = "DJI'",
  brandSubtitle = "",
  brandBadge,
  navItems,
  activeHref,
  renderNavLink,
  topbarLeft,
  topbarRight,
  sidebarPromo,
  sidebarFooter,
  workspaceFooter,
  sidebarCollapsed = false,
  onToggleSidebarCollapsed,
  sidebarToggleLabels,
  children,
}: AppShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerRendered, setDrawerRendered] = useState(false);
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [sectionOverrides, setSectionOverrides] = useState<Record<string, boolean>>({});
  const drawerId = useId();
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const drawerPanelRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);

  const groupedSections = useMemo(() => groupNavItems(navItems), [navItems]);
  const activeItemLabel = useMemo(
    () => navItems.find((item) => item.href === activeHref)?.label ?? null,
    [navItems, activeHref],
  );

  // Fermeture automatique du tiroir lors d'un changement de route
  useEffect(() => {
    setDrawerOpen(false);
  }, [activeHref]);

  // Orchestration montage/démontage fluide (ouverture 220ms + fermeture 220ms sans conflit)
  useEffect(() => {
    if (drawerOpen) {
      setDrawerRendered(true);
      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (reduced) {
        setDrawerVisible(true);
        return undefined;
      }
      let innerFrame = 0;
      const outerFrame = window.requestAnimationFrame(() => {
        innerFrame = window.requestAnimationFrame(() => {
          setDrawerVisible(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(outerFrame);
        if (innerFrame) window.cancelAnimationFrame(innerFrame);
      };
    }

    setDrawerVisible(false);
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setDrawerRendered(false);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setDrawerRendered(false);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [drawerOpen]);

  useEffect(() => {
    if (drawerRendered && drawerVisible) {
      closeButtonRef.current?.focus();
    }
  }, [drawerRendered, drawerVisible]);

  useEffect(() => {
    if (drawerOpen) {
      wasOpenRef.current = true;
      const previousBodyOverflow = document.body.style.overflow;
      const previousHtmlOverflow = document.documentElement.style.overflow;
      document.body.style.overflow = "hidden";
      document.documentElement.style.overflow = "hidden";

      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          setDrawerOpen(false);
          return;
        }
        if (event.key === "Tab" && drawerPanelRef.current) {
          const focusables = Array.from(
            drawerPanelRef.current.querySelectorAll<HTMLElement>(
              'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          ).filter((el) => el.offsetParent !== null);
          if (focusables.length === 0) return;
          const first = focusables[0]!;
          const last = focusables[focusables.length - 1]!;
          const active = document.activeElement as HTMLElement | null;
          if (event.shiftKey) {
            if (!active || active === first || !drawerPanelRef.current.contains(active)) {
              event.preventDefault();
              last.focus();
            }
          } else if (!active || active === last || !drawerPanelRef.current.contains(active)) {
            event.preventDefault();
            first.focus();
          }
        }
      };
      window.addEventListener("keydown", onKeyDown);
      return () => {
        document.body.style.overflow = previousBodyOverflow;
        document.documentElement.style.overflow = previousHtmlOverflow;
        window.removeEventListener("keydown", onKeyDown);
      };
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      menuButtonRef.current?.focus();
    }
    return undefined;
  }, [drawerOpen]);

  function isSectionOpen(group: NavSectionGroup, groupIdx: number): boolean {
    if (groupIdx === 0 || !group.title) return true;
    const containsActiveRoute = group.items.some((i) => i.href === activeHref);
    if (containsActiveRoute) return true;
    const explicit = sectionOverrides[group.title];
    if (typeof explicit === "boolean") return explicit;
    return !group.defaultCollapsed;
  }

  function toggleSection(group: NavSectionGroup, groupIdx: number) {
    if (groupIdx === 0 || !group.title) return;
    const current = isSectionOpen(group, groupIdx);
    setSectionOverrides((prev) => ({
      ...prev,
      [group.title!]: !current,
    }));
  }

  function renderGroupedNav(ariaLabel: string, onItemNavigate?: () => void): ReactNode {
    return (
      <nav aria-label={ariaLabel} className="flex flex-col gap-3.5">
        {groupedSections.map((group, groupIdx) => {
          const open = isSectionOpen(group, groupIdx);
          const collapsible = groupIdx > 0 && Boolean(group.title);

          return (
            <div key={group.title ?? `group-${groupIdx}`} className="flex flex-col gap-1">
              {group.title ? (
                collapsible ? (
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => toggleSection(group, groupIdx)}
                    className="flex items-center justify-between rounded-lg px-3 py-1 text-left text-[10px] font-bold tracking-[0.12em] text-[#8A8A94] uppercase transition hover:bg-white/[0.04] hover:text-[#D4D4D8]"
                  >
                    <span className="truncate">{group.title}</span>
                    <span className="flex items-center gap-1.5">
                      {!open ? (
                        <span className="rounded-full bg-white/[0.08] px-1.5 py-0.5 text-[9px] font-semibold text-[#B4B4BE]">
                          {group.items.length}
                        </span>
                      ) : null}
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className={`h-3 w-3 transition-transform duration-150 ${
                          open ? "rotate-180" : ""
                        }`}
                      >
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    </span>
                  </button>
                ) : (
                  <p className="px-3 pb-1 text-[10px] font-bold tracking-[0.12em] text-[#787882] uppercase">
                    {group.title}
                  </p>
                )
              ) : null}

              {open
                ? group.items.map((item) => {
                    const isActive = activeHref === item.href;
                    const linkClass = `group flex min-h-[38px] items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13px] font-medium transition-[background-color,color,box-shadow,transform] duration-150 ${
                      isActive
                        ? "bg-[var(--ros-shell-active)] text-[var(--ros-brand-gold)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                        : "text-[var(--ros-shell-muted)] hover:bg-white/[0.05] hover:text-white"
                    }`;
                    return (
                      <div key={item.href} onClick={onItemNavigate}>
                        {renderNavLink(item, isActive, linkClass)}
                      </div>
                    );
                  })
                : null}
            </div>
          );
        })}
      </nav>
    );
  }

  return (
    <div className="min-h-screen w-full max-w-none bg-[var(--ros-shell-bg)]">
      <a
        href="#ros-main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-5 focus:z-[100] focus:rounded-[10px] focus:bg-[var(--ros-brand-gold)] focus:px-4 focus:py-2.5 focus:text-sm focus:font-bold focus:text-[var(--ros-ink)]"
      >
        Aller au contenu principal
      </a>

      <div
        className={`relative flex min-h-screen w-full max-w-none flex-col bg-[var(--ros-shell-bg)] lg:grid ${
          sidebarCollapsed
            ? "lg:grid-cols-[minmax(0,1fr)]"
            : "lg:grid-cols-[232px_minmax(0,1fr)]"
        }`}
      >
        {/* Tiroir mobile/tablette accessible (< 1024px) */}
        {drawerRendered ? (
          <div className="fixed inset-0 z-50 lg:hidden">
            <div
              aria-hidden="true"
              className={`fixed inset-0 bg-black/65 backdrop-blur-[2px] transition-opacity duration-[180ms] ease-out ${
                drawerVisible ? "opacity-100" : "opacity-0"
              }`}
              onClick={() => setDrawerOpen(false)}
            />
            <div
              ref={drawerPanelRef}
              id={drawerId}
              role="dialog"
              aria-modal="true"
              aria-label="Menu de navigation"
              data-state={drawerVisible ? "open" : "closed"}
              className={`fixed inset-y-0 left-0 z-10 flex w-[min(300px,86vw)] flex-col border-r border-white/10 bg-gradient-to-b from-[#141415] to-[#0B0B0C] text-[var(--ros-shell-text)] shadow-2xl transition-[transform,translate] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                drawerVisible ? "translate-x-0" : "-translate-x-full"
              }`}
            >
              <div className="flex min-h-[60px] shrink-0 items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  {brandLogo ?? (
                    <span className="truncate text-base font-extrabold tracking-tight text-white">
                      {renderFallbackWordmark(brandName)}
                      {brandSubtitle ? (
                        <small className="ml-0.5 align-top text-[11px] font-bold text-[var(--ros-brand-accent)]">
                          {brandSubtitle}
                        </small>
                      ) : null}
                    </span>
                  )}
                </div>
                <button
                  ref={closeButtonRef}
                  type="button"
                  aria-label="Fermer le menu"
                  onClick={() => setDrawerOpen(false)}
                  className="inline-flex min-h-[38px] items-center justify-center rounded-[10px] border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ros-brand-gold)]"
                >
                  Fermer
                </button>
              </div>

              {brandBadge ? (
                <div className="shrink-0 border-b border-white/10 px-4 py-2.5">{brandBadge}</div>
              ) : null}

              <div
                data-drawer-scroll="true"
                className="flex-1 overflow-y-auto overscroll-contain px-3 py-4"
              >
                {renderGroupedNav("Navigation mobile", () => setDrawerOpen(false))}
                {sidebarPromo ? <div className="mt-5">{sidebarPromo}</div> : null}
              </div>

              {sidebarFooter ? (
                <div className="shrink-0 border-t border-white/10 bg-[#0B0B0C] p-3.5">
                  {sidebarFooter}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Barre latérale noire (>= 1024px), masquable en mode Plein Écran Salle */}
        {!sidebarCollapsed ? (
          <aside
            aria-label="Menu principal"
            className="hidden flex-col border-r border-white/[0.06] bg-gradient-to-b from-[#141415] to-[#0B0B0C] px-3.5 pt-5 pb-4 text-[var(--ros-shell-muted)] lg:flex"
          >
            <div className="flex flex-col gap-3 px-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  {brandLogo ?? (
                    <span className="truncate text-[18px] font-extrabold tracking-tight text-white">
                      {renderFallbackWordmark(brandName)}
                      {brandSubtitle ? (
                        <small className="ml-0.5 align-top text-[11px] font-bold text-[var(--ros-brand-accent)]">
                          {brandSubtitle}
                        </small>
                      ) : null}
                    </span>
                  )}
                </div>

                {onToggleSidebarCollapsed ? (
                  <button
                    type="button"
                    onClick={onToggleSidebarCollapsed}
                    title={sidebarToggleLabels?.collapse ?? "Mode plein écran"}
                    aria-label={sidebarToggleLabels?.collapse ?? "Mode plein écran"}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-[#B4B4BE] transition hover:bg-white/10 hover:text-white"
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="h-3.5 w-3.5"
                    >
                      <rect x="3" y="4" width="18" height="16" rx="2" />
                      <path d="M9 4v16m6-10-3 2 3 2" />
                    </svg>
                  </button>
                ) : null}
              </div>
              {brandBadge ? <div>{brandBadge}</div> : null}
            </div>

            <div className="mt-5 flex-1 overflow-y-auto pr-0.5">
              {renderGroupedNav("Navigation principale")}
            </div>

            {sidebarPromo ? <div className="mt-4">{sidebarPromo}</div> : null}

            {sidebarFooter ? (
              <div className="mt-4 border-t border-white/[0.07] pt-3.5">{sidebarFooter}</div>
            ) : null}
          </aside>
        ) : null}

        {/* Colonne de travail */}
        <div
          className={`flex w-full max-w-none min-w-0 flex-1 flex-col px-2 pb-2 sm:px-2.5 sm:pb-2.5 lg:pt-0 lg:pr-3 lg:pb-3 ${
            sidebarCollapsed ? "lg:pl-3" : "lg:pl-0"
          }`}
        >
          <header className="flex min-h-[60px] w-full max-w-none items-center justify-between gap-2 px-1.5 py-2 text-[var(--ros-shell-text)] sm:px-3 lg:min-h-[64px] lg:px-4">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <button
                ref={menuButtonRef}
                type="button"
                aria-expanded={drawerOpen}
                aria-controls={drawerId}
                aria-label="Ouvrir le menu de navigation"
                onClick={() => setDrawerOpen(true)}
                className="inline-flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center gap-1.5 rounded-[10px] border border-white/10 bg-[var(--ros-shell-surface)] px-2.5 text-sm font-semibold text-[var(--ros-brand-gold)] hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ros-brand-gold)] lg:hidden"
              >
                <svg
                  aria-hidden="true"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <line x1="3" y1="6" x2="21" y2="6" />
                  <line x1="3" y1="12" x2="21" y2="12" />
                  <line x1="3" y1="18" x2="21" y2="18" />
                </svg>
                <span className="hidden sm:inline">Menu</span>
              </button>

              {/* Bouton de réouverture rapide de la barre latérale lorsque le Mode Plein Écran est actif (>= 1024px) */}
              {sidebarCollapsed && onToggleSidebarCollapsed ? (
                <button
                  type="button"
                  onClick={onToggleSidebarCollapsed}
                  className="hidden min-h-[38px] shrink-0 items-center gap-2 rounded-[10px] border border-[#FF8604]/40 bg-[#FF8604]/15 px-3 py-1.5 text-xs font-bold text-[#FFA33A] transition hover:bg-[#FF8604]/25 lg:inline-flex"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-3.5 w-3.5"
                  >
                    <rect x="3" y="4" width="18" height="16" rx="2" />
                    <path d="M9 4v16m4-10 3 2-3 2" />
                  </svg>
                  <span>{sidebarToggleLabels?.expand ?? "Afficher le menu"}</span>
                </button>
              ) : null}

              {topbarLeft ? (
                <div className="min-w-0 flex-1">{topbarLeft}</div>
              ) : activeItemLabel ? (
                <span className="truncate text-sm font-semibold text-white lg:hidden">
                  {activeItemLabel}
                </span>
              ) : null}
            </div>

            {topbarRight ? (
              <div className="flex shrink-0 items-center gap-2 sm:gap-3">{topbarRight}</div>
            ) : null}
          </header>

          <main
            id="ros-main-content"
            tabIndex={-1}
            className="flex min-h-[calc(100vh-4.75rem)] w-full max-w-none min-w-0 flex-1 flex-col gap-6 rounded-[15px] bg-[var(--ros-surface)] p-4 text-[var(--ros-ink)] sm:p-6 lg:rounded-[var(--ros-radius-main)]"
          >
            <div
              key={activeHref}
              data-ros-route-container={activeHref}
              className="ros-anim-route flex w-full max-w-none min-w-0 flex-1 flex-col gap-6"
            >
              {children}
            </div>

            {workspaceFooter ? (
              <footer className="mt-auto flex w-full max-w-none flex-wrap items-center justify-between gap-2 border-t border-[var(--ros-border-subtle)] pt-3.5 text-xs text-[var(--ros-text-muted)]">
                {workspaceFooter}
              </footer>
            ) : null}
          </main>
        </div>
      </div>
    </div>
  );
}
