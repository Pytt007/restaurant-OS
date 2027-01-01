export type VenuePublicationStatus = "draft" | "active" | "suspended" | "closed";

export interface UnpublishedVenueNoticeCopy {
  title: string;
  message: string;
  scheduleHint: string | null;
}

/**
 * Message unifié entre l'administration (`/app/*`) et les pages publiques en aperçu propriétaire
 * (`/r/{slug}`, `/r/{slug}/carte`) lorsqu'un établissement n'est pas encore publié (`draft`, `suspended`, `closed`).
 */
export function formatUnpublishedVenueNotice(params: {
  status: Exclude<VenuePublicationStatus, "active">;
  activeSchedulesCount?: number | undefined;
  locale?: "fr" | "en" | undefined;
}): UnpublishedVenueNoticeCopy {
  const isEn = params.locale === "en";

  if (params.status === "draft") {
    const scheduleHint =
      params.activeSchedulesCount === undefined
        ? null
        : params.activeSchedulesCount === 0
          ? isEn
            ? "0 active service schedule configured."
            : "0 service horaire actif configuré."
          : isEn
            ? `${params.activeSchedulesCount} active service schedule(s) configured — ready for activation.`
            : `${params.activeSchedulesCount} service(s) horaire(s) actif(s) configuré(s) — prêt pour l'activation.`;

    return {
      title: isEn
        ? "Unpublished page (draft)"
        : "Page non publiée (brouillon)",
      message: isEn
        ? "Unpublished page — configure at least one service schedule, then activate the restaurant to open your public booking and menu pages."
        : "Page non publiée — configurez au moins un horaire puis activez l’établissement.",
      scheduleHint,
    };
  }

  if (params.status === "suspended") {
    return {
      title: isEn ? "Public pages suspended" : "Pages publiques suspendues",
      message: isEn
        ? "Subscription suspended — renew your plan to reopen public online bookings and digital menu."
        : "Abonnement suspendu — régularisez votre formule pour rouvrir la réservation en ligne et la carte publique.",
      scheduleHint: null,
    };
  }

  return {
    title: isEn ? "Closed restaurant" : "Établissement clôturé",
    message: isEn
      ? "This restaurant is permanently closed; public booking and menu pages are disabled."
      : "Cet établissement est clôturé ; les pages publiques de réservation et de carte sont désactivées.",
    scheduleHint: null,
  };
}
