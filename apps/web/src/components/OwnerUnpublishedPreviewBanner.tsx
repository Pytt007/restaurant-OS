"use client";

import { useI18n } from "@/lib/i18n";
import { formatUnpublishedVenueNotice } from "@/lib/publication-status-copy";
import { AlertBanner, getActionButtonClassName } from "@ros/ui";
import Link from "next/link";

export function OwnerUnpublishedPreviewBanner({
  slug,
  status,
  activeSchedulesCount,
  currentPage,
}: {
  slug: string;
  status: "draft" | "suspended" | "closed";
  activeSchedulesCount: number;
  currentPage: "booking" | "menu";
}) {
  const { locale, tr } = useI18n();
  const copy = formatUnpublishedVenueNotice({
    status,
    activeSchedulesCount,
    locale,
  });

  return (
    <AlertBanner
      variant={status === "suspended" ? "danger" : "pending"}
      title={`${copy.title} — ${tr("Aperçu propriétaire uniquement", "Owner preview only")}`}
    >
      <div className="flex flex-col gap-3">
        <p className="text-xs leading-relaxed sm:text-sm">
          {copy.message}
          {copy.scheduleHint ? ` (${copy.scheduleHint})` : ""}{" "}
          {tr(
            "Les clients externes ne voient pas encore cette page.",
            "External guests cannot see this page yet.",
          )}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {status === "draft" ? (
            <>
              <Link href="/app/horaires" className={getActionButtonClassName("primary")}>
                {tr("Configurer les horaires", "Configure schedules")}
              </Link>
              <Link href="/app/abonnement" className={getActionButtonClassName("secondary")}>
                {tr("Activer l'établissement", "Activate restaurant")}
              </Link>
            </>
          ) : (
            <Link href="/app/abonnement" className={getActionButtonClassName("primary")}>
              {tr("Gérer l'abonnement", "Manage subscription")}
            </Link>
          )}
          {currentPage === "booking" ? (
            <Link
              href={`/r/${encodeURIComponent(slug)}/carte`}
              className={getActionButtonClassName("secondary")}
            >
              {tr("Aperçu Carte QR →", "Preview QR Menu →")}
            </Link>
          ) : (
            <Link
              href={`/r/${encodeURIComponent(slug)}`}
              className={getActionButtonClassName("secondary")}
            >
              {tr("← Aperçu Réservation", "← Preview Booking")}
            </Link>
          )}
          <Link href="/app/vue-ensemble" className={getActionButtonClassName("secondary")}>
            {tr("Tableau de bord", "Dashboard")}
          </Link>
        </div>
      </div>
    </AlertBanner>
  );
}
