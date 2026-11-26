"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

export interface AppShellNavItem {
  readonly href: string;
  readonly label: string;
  readonly section?: string | undefined;
}

export interface AppShellProps {
  brandName?: string;
  brandBadge?: ReactNode;
  navItems: readonly AppShellNavItem[];
  activeHref: string;
  renderNavLink: (item: AppShellNavItem, isActive: boolean, className: string) => ReactNode;
  sidebarFooter?: ReactNode;
  children: ReactNode;
}

interface NavSectionGroup {
  readonly title: string | null;
  readonly items: readonly AppShellNavItem[];
}

function groupNavItems(items: readonly AppShellNavItem[]): readonly NavSectionGroup[] {
  const groups: Array<{ title: string | null; items: AppShellNavItem[] }> = [];
  for (const item of items) {
    const title = item.section ?? null;
    const last = groups[groups.length - 1];
    if (last && last.title === title) {
      last.items.push(item);
    } else {
      groups.push({ title, items: [item] });
    }
  }
  return groups;
}

/**
 * AppShell consolidé ClickUp V0.4 découplé du routeur Next.js :
 * - Desktop (>= 1024px) : barre latérale fixe structurée par sections métier.
 * - Tablette & smartphone (< 1024px) : barre supérieure compacte (~56px) + bouton Menu
 *   ouvrant un tiroir accessible (clavier, Escape, focus, fermeture automatique après navigation).
 */
export function AppShell({
  brandName = "Restaurant OS",
  brandBadge,
  navItems,
  activeHref,
  renderNavLink,
  sidebarFooter,
  children,
}: AppShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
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

  // Gestion clavier (Escape + piège de focus Tab/Shift+Tab), verrouillage du scroll arrière-plan et restitution du focus
  useEffect(() => {
    if (drawerOpen) {
      wasOpenRef.current = true;
      const previousBodyOverflow = document.body.style.overflow;
      const previousHtmlOverflow = document.documentElement.style.overflow;
      document.body.style.overflow = "hidden";
      document.documentElement.style.overflow = "hidden";
      closeButtonRef.current?.focus();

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

  function renderGroupedNav(
    ariaLabel: string,
    onItemNavigate?: () => void,
  ): ReactNode {
    return (
      <nav aria-label={ariaLabel} className="flex flex-col gap-4">
        {groupedSections.map((group, groupIdx) => (
          <div key={group.title ?? `group-${groupIdx}`} className="flex flex-col gap-1">
            {group.title ? (
              <p className="px-3 pb-0.5 text-[11px] font-semibold tracking-wider text-[var(--ros-text-muted)] uppercase">
                {group.title}
              </p>
            ) : null}
            {group.items.map((item) => {
              const isActive = activeHref === item.href;
              const linkClass = `flex min-h-[40px] items-center rounded-[var(--ros-radius-control)] px-3 py-2 text-sm font-medium transition-colors duration-150 ${
                isActive
                  ? "bg-[var(--ros-neutral-badge-bg)] text-[var(--ros-neutral-badge-text)]"
                  : "text-[var(--ros-text-muted)] hover:bg-[var(--ros-bg)] hover:text-[var(--ros-ink)]"
              }`;
              return (
                <div key={item.href} onClick={onItemNavigate}>
                  {renderNavLink(item, isActive, linkClass)}
                </div>
              );
            })}
          </div>
        ))}
      </nav>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--ros-bg)] lg:grid lg:grid-cols-[248px_1fr]">
      {/* Barre mobile/tablette compacte (< 1024px, ~56px de hauteur) */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-[var(--ros-border)] bg-[var(--ros-surface)] px-4 lg:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--ros-brand-primary)]"
          />
          <span className="truncate text-sm font-semibold text-[var(--ros-ink)]">
            {brandName}
          </span>
          {activeItemLabel ? (
            <span className="hidden truncate text-xs text-[var(--ros-text-muted)] sm:inline">
              · {activeItemLabel}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {brandBadge ? <div className="hidden sm:block">{brandBadge}</div> : null}
          <button
            ref={menuButtonRef}
            type="button"
            aria-expanded={drawerOpen}
            aria-controls={drawerId}
            aria-label="Ouvrir le menu de navigation"
            onClick={() => setDrawerOpen(true)}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-1.5 text-sm font-medium text-[var(--ros-ink)] transition-colors hover:bg-[var(--ros-bg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ros-brand-primary)]"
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
            <span>Menu</span>
          </button>
        </div>
      </header>

      {/* Tiroir mobile/tablette accessible */}
      {drawerOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            aria-hidden="true"
            className="fixed inset-0 bg-black/40"
            onClick={() => setDrawerOpen(false)}
          />
          <div
            ref={drawerPanelRef}
            id={drawerId}
            role="dialog"
            aria-modal="true"
            aria-label="Menu de navigation"
            className="fixed inset-y-0 left-0 z-10 flex w-[min(304px,86vw)] flex-col border-r border-[var(--ros-border)] bg-[var(--ros-surface)] shadow-xl"
          >
            <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[var(--ros-border)] px-4">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--ros-brand-primary)]"
                />
                <span className="truncate text-sm font-semibold text-[var(--ros-ink)]">
                  {brandName}
                </span>
                {brandBadge ?? null}
              </div>
              <button
                ref={closeButtonRef}
                type="button"
                aria-label="Fermer le menu"
                onClick={() => setDrawerOpen(false)}
                className="inline-flex min-h-[38px] items-center justify-center rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--ros-ink)] hover:bg-[var(--ros-bg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ros-brand-primary)]"
              >
                Fermer
              </button>
            </div>

            <div
              data-drawer-scroll="true"
              className="flex-1 overflow-y-auto overscroll-contain px-3 py-4"
            >
              {renderGroupedNav("Navigation mobile", () => setDrawerOpen(false))}
            </div>

            {sidebarFooter ? (
              <div className="shrink-0 border-t border-[var(--ros-border)] bg-[var(--ros-surface)] p-4">
                {sidebarFooter}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Barre latérale fixe desktop (>= 1024px) */}
      <aside className="hidden border-r border-[var(--ros-border)] bg-[var(--ros-surface)] p-4 lg:flex lg:min-h-screen lg:flex-col">
        <div className="flex flex-col items-start gap-2">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-2.5 rounded-full bg-[var(--ros-brand-primary)]"
            />
            <span className="text-base font-semibold text-[var(--ros-ink)]">{brandName}</span>
          </div>
          {brandBadge ?? null}
        </div>

        <div className="mt-5 flex-1">{renderGroupedNav("Navigation principale")}</div>

        {sidebarFooter ? (
          <div className="mt-4 border-t border-[var(--ros-border)] pt-4">
            {sidebarFooter}
          </div>
        ) : null}
      </aside>

      <main className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-6 p-4 sm:p-6">
        {children}
      </main>
    </div>
  );
}
