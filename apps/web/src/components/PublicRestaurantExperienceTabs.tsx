"use client";

import {
  PublicBookingFlow,
  type PublicOwnerPreviewMeta,
  type PublicRestaurantSummary,
} from "@/components/PublicBookingFlow";
import { PublicEventsShowcase } from "@/components/PublicEventsShowcase";
import { useI18n } from "@/lib/i18n";
import Link from "next/link";
import { useCallback, useState } from "react";

type PublicBookingTab = "table" | "events" | "daypass";

export interface PublicRestaurantExperienceTabsProps {
  hasDigitalMenu: boolean;
  restaurant: PublicRestaurantSummary;
  ownerPreview?: PublicOwnerPreviewMeta | undefined;
}

/**
 * Orchestrateur UX sans scroll superflu sur `/r/{slug}` :
 * - Onglet « Réserver une table » affiché immédiatement au-dessus de la ligne de flottaison mobile.
 * - Onglets « Événements » et « Day-Pass » affichés dynamiquement avec badge compteur dès qu'une offre existe.
 * - Bouton direct « Voir la Carte → » relié à `/r/{slug}/carte` lorsque la carte QR est active.
 */
export function PublicRestaurantExperienceTabs({
  hasDigitalMenu,
  restaurant,
  ownerPreview,
}: PublicRestaurantExperienceTabsProps) {
  const { tr } = useI18n();
  const [activeTab, setActiveTab] = useState<PublicBookingTab>("table");
  const [counts, setCounts] = useState({ eventsCount: 0, dayPassCount: 0 });

  const handleCountsChange = useCallback(
    (next: { eventsCount: number; dayPassCount: number }) => {
      setCounts((prev) =>
        prev.eventsCount === next.eventsCount && prev.dayPassCount === next.dayPassCount
          ? prev
          : next,
      );
    },
    [],
  );

  const showQuickBar =
    hasDigitalMenu || counts.eventsCount > 0 || counts.dayPassCount > 0;

  return (
    <div className="flex flex-col gap-5">
      {showQuickBar ? (
        <nav
          aria-label={tr("Expériences disponibles", "Available experiences")}
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ros-radius-card)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-2 shadow-[var(--ros-shadow-card)]"
        >
          <div
            role="tablist"
            className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto whitespace-nowrap"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "table"}
              onClick={() => setActiveTab("table")}
              className={`inline-flex min-h-[40px] items-center gap-2 rounded-[var(--ros-radius-control)] px-4 py-2 text-xs font-bold transition sm:text-sm ${
                activeTab === "table"
                  ? "bg-[#0F0F10] text-[#FFA33A] shadow-xs"
                  : "text-[var(--ros-text-muted)] hover:bg-[var(--ros-bg)] hover:text-[var(--ros-ink)]"
              }`}
            >
              <span>{tr("Réserver une table", "Book a table")}</span>
            </button>

            {counts.eventsCount > 0 ? (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "events"}
                onClick={() => setActiveTab("events")}
                className={`inline-flex min-h-[40px] items-center gap-2 rounded-[var(--ros-radius-control)] px-4 py-2 text-xs font-bold transition sm:text-sm ${
                  activeTab === "events"
                    ? "bg-[#0F0F10] text-[#FFA33A] shadow-xs"
                    : "text-[var(--ros-text-muted)] hover:bg-[var(--ros-bg)] hover:text-[var(--ros-ink)]"
                }`}
              >
                <span>{tr("Événements & Brunchs", "Events & Brunches")}</span>
                <span className="rounded-full bg-[#FF8604]/20 px-2 py-0.5 text-[11px] font-extrabold text-[#FF8604]">
                  {counts.eventsCount}
                </span>
              </button>
            ) : null}

            {counts.dayPassCount > 0 ? (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "daypass"}
                onClick={() => setActiveTab("daypass")}
                className={`inline-flex min-h-[40px] items-center gap-2 rounded-[var(--ros-radius-control)] px-4 py-2 text-xs font-bold transition sm:text-sm ${
                  activeTab === "daypass"
                    ? "bg-[#0F0F10] text-[#FFA33A] shadow-xs"
                    : "text-[var(--ros-text-muted)] hover:bg-[var(--ros-bg)] hover:text-[var(--ros-ink)]"
                }`}
              >
                <span>{tr("Day-Pass & Piscine", "Day-Pass & Pool")}</span>
                <span className="rounded-full bg-[#FF8604]/20 px-2 py-0.5 text-[11px] font-extrabold text-[#FF8604]">
                  {counts.dayPassCount}
                </span>
              </button>
            ) : null}
          </div>

          {hasDigitalMenu ? (
            <Link
              href={`/r/${encodeURIComponent(restaurant.slug)}/carte`}
              className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-[var(--ros-radius-control)] border border-[var(--ros-brand-primary)]/35 bg-[var(--ros-bg)] px-3.5 py-2 text-xs font-bold text-[var(--ros-brand-primary)] transition hover:border-[var(--ros-brand-primary)] sm:text-sm"
            >
              <span>{tr("Voir la Carte →", "View Menu →")}</span>
            </Link>
          ) : null}
        </nav>
      ) : null}

      {/* Charge les compteurs Événements / Day-Pass en arrière-plan et n'affiche que l'onglet actif */}
      <PublicEventsShowcase
        slug={restaurant.slug}
        timezone={restaurant.timezone}
        hasDigitalMenu={hasDigitalMenu}
        disabled={Boolean(ownerPreview)}
        displaySection={
          activeTab === "events"
            ? "events"
            : activeTab === "daypass"
              ? "daypass"
              : "none"
        }
        onCountsChange={handleCountsChange}
      />

      {activeTab === "table" ? (
        <PublicBookingFlow
          source="public"
          restaurant={restaurant}
          ownerPreview={ownerPreview}
        />
      ) : null}
    </div>
  );
}
