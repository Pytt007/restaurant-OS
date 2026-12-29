"use client";

import { LocalQrCodeBadge } from "@/components/LocalQrCodeBadge";
import { formatXofPrice } from "@/components/PublicDigitalMenuView";
import { useI18n } from "@/lib/i18n";
import type {
  DayPassTicketSummaryDto,
  EventTicketSummaryDto,
  MenuCategoryDto,
  ReservationPreorderSummaryDto,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  FieldInput,
  NeutralBadge,
  StatusBadge,
} from "@ros/ui";
import { useCallback, useEffect, useState } from "react";

export function GuestTicketAndPreorderSection({
  reference,
  rawToken,
  reservationState,
  eventTicket,
  dayPassTicket,
  initialPreorder,
}: {
  reference: string;
  rawToken: string | null;
  reservationState: string;
  eventTicket?: EventTicketSummaryDto | null | undefined;
  dayPassTicket?: DayPassTicketSummaryDto | null | undefined;
  initialPreorder?: ReservationPreorderSummaryDto | null | undefined;
}) {
  const { tr, isEn } = useI18n();

  const [preorder, setPreorder] = useState<ReservationPreorderSummaryDto | null>(
    initialPreorder ?? null,
  );
  const [categories, setCategories] = useState<MenuCategoryDto[]>([]);
  const [openComposer, setOpenComposer] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [loadingMenu, setLoadingMenu] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "danger";
    message: string;
  } | null>(null);

  const canModifyPreorder =
    reservationState === "pending" ||
    reservationState === "confirmed" ||
    reservationState === "checked_in";

  const loadPreorderCatalog = useCallback(async () => {
    if (!rawToken) return;
    setLoadingMenu(true);
    try {
      const res = await fetch(
        `/api/v1/public/reservations/${encodeURIComponent(reference)}/preorder`,
        {
          headers: { "x-reservation-token": rawToken },
          cache: "no-store",
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: {
          preorder: ReservationPreorderSummaryDto;
          categories: MenuCategoryDto[];
        };
      };
      if (res.ok && json.data) {
        setPreorder(json.data.preorder);
        setCategories(json.data.categories);
        const qMap: Record<string, number> = {};
        const nMap: Record<string, string> = {};
        for (const line of json.data.preorder.lines) {
          if (line.menuItemId) {
            qMap[line.menuItemId] = line.quantity;
            if (line.guestNote) nMap[line.menuItemId] = line.guestNote;
          }
        }
        setQuantities(qMap);
        setNotes(nMap);
      }
    } finally {
      setLoadingMenu(false);
    }
  }, [rawToken, reference]);

  useEffect(() => {
    if (openComposer && categories.length === 0) {
      void loadPreorderCatalog();
    }
  }, [openComposer, categories.length, loadPreorderCatalog]);

  function adjustQuantity(menuItemId: string, delta: number) {
    setQuantities((curr) => {
      const next = Math.max(0, Math.min(25, (curr[menuItemId] ?? 0) + delta));
      const copy = { ...curr };
      if (next === 0) {
        delete copy[menuItemId];
      } else {
        copy[menuItemId] = next;
      }
      return copy;
    });
  }

  async function handleSavePreorder() {
    if (!rawToken) return;
    setSaving(true);
    setFeedback(null);
    try {
      const items = Object.entries(quantities)
        .filter(([, qty]) => qty > 0)
        .map(([menuItemId, quantity]) => ({
          menuItemId,
          quantity,
          guestNote: notes[menuItemId]?.trim() || null,
        }));

      const res = await fetch(
        `/api/v1/public/reservations/${encodeURIComponent(reference)}/preorder`,
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-reservation-token": rawToken,
          },
          body: JSON.stringify({ items }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { preorder: ReservationPreorderSummaryDto };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Impossible d'enregistrer la pré-commande.");
      }
      setPreorder(json.data.preorder);
      setOpenComposer(false);
      setFeedback({
        type: "success",
        message: tr(
          "Pré-commande transmise à l'établissement ! Elle est visible par l'équipe en salle et en cuisine.",
          "Pre-order sent to the restaurant! It is now visible to the floor & kitchen team.",
        ),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {/* 0. PASS QR DAY-PASS / BEACH CLUB / CABANA VIP */}
      {dayPassTicket ? (
        <Card className="p-5 sm:p-6">
          <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
            <div className="flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                  {tr("Day-Pass Digital & Minimum Spend", "Digital Day-Pass & Minimum Spend")}
                </p>
                {dayPassTicket.passState === "checked_in" ? (
                  <StatusBadge variant="success">
                    {tr("Entrée validée ✓", "Checked in ✓")}
                  </StatusBadge>
                ) : dayPassTicket.passState === "valid" ? (
                  <StatusBadge variant="success">
                    {tr("Pass actif", "Valid pass")}
                  </StatusBadge>
                ) : dayPassTicket.passState === "pending_payment" ? (
                  <StatusBadge variant="pending">
                    {tr(
                      "Activé dès garantie Mobile Money / Empreinte CB",
                      "Activates upon Mobile Money / Card Hold",
                    )}
                  </StatusBadge>
                ) : (
                  <StatusBadge variant="danger">{tr("Annulé", "Canceled")}</StatusBadge>
                )}
              </div>

              <h2 className="mt-1.5 text-xl font-bold text-[var(--ros-ink)]">
                {isEn && dayPassTicket.offerTitleEn
                  ? dayPassTicket.offerTitleEn
                  : dayPassTicket.offerTitleFr}
              </h2>
              <p className="mt-0.5 text-xs font-medium text-[var(--ros-text-muted)]">
                {dayPassTicket.bookingDate} · {dayPassTicket.checkInTime} –{" "}
                {dayPassTicket.checkOutTime}
              </p>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <code className="rounded-[var(--ros-radius-icon)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-1 font-mono text-sm font-bold tracking-wider text-[var(--ros-ink)]">
                  {dayPassTicket.passCode}
                </code>
                <NeutralBadge>
                  {dayPassTicket.unitsCount}× · {dayPassTicket.guestsCount}{" "}
                  {tr("pers.", "guests")}
                </NeutralBadge>
                {dayPassTicket.totalGuaranteeXof > 0 ? (
                  <NeutralBadge>
                    {formatXofPrice(dayPassTicket.totalGuaranteeXof)}
                  </NeutralBadge>
                ) : null}
              </div>
            </div>

            <LocalQrCodeBadge
              value={dayPassTicket.passCode}
              size={152}
              downloadFilename={`daypass-${dayPassTicket.passCode}.png`}
              caption={dayPassTicket.passCode}
              showDownload
            />
          </div>
        </Card>
      ) : null}

      {/* 1. BILLET ÉVÉNEMENTIEL QR CODE (si réservation rattachée à un événement) */}
      {eventTicket ? (
        <Card className="p-5 sm:p-6">
          <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
            <div className="flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                  {tr("Billet Digital Événement", "Digital Event Ticket")}
                </p>
                {eventTicket.ticketState === "checked_in" ? (
                  <StatusBadge variant="success">
                    {tr("Entrée validée ✓", "Checked in ✓")}
                  </StatusBadge>
                ) : eventTicket.ticketState === "valid" ? (
                  <StatusBadge variant="success">
                    {tr("Billet actif", "Valid ticket")}
                  </StatusBadge>
                ) : eventTicket.ticketState === "pending_payment" ? (
                  <StatusBadge variant="pending">
                    {tr("Activé dès paiement Mobile Money", "Activates upon Mobile Money payment")}
                  </StatusBadge>
                ) : (
                  <StatusBadge variant="danger">
                    {tr("Annulé", "Canceled")}
                  </StatusBadge>
                )}
              </div>

              <h2 className="mt-1.5 text-xl font-bold text-[var(--ros-ink)]">
                {isEn && eventTicket.eventTitleEn
                  ? eventTicket.eventTitleEn
                  : eventTicket.eventTitleFr}
              </h2>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <code className="rounded-[var(--ros-radius-icon)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-1 font-mono text-sm font-bold tracking-wider text-[var(--ros-ink)]">
                  {eventTicket.ticketCode}
                </code>
                <NeutralBadge>
                  {eventTicket.seatsCount} {tr("place(s)", "seat(s)")}
                </NeutralBadge>
                {eventTicket.totalAmountXof > 0 ? (
                  <NeutralBadge>{formatXofPrice(eventTicket.totalAmountXof)}</NeutralBadge>
                ) : null}
                {eventTicket.dressCode ? (
                  <NeutralBadge>{eventTicket.dressCode}</NeutralBadge>
                ) : null}
              </div>

              <p className="mt-3 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                {eventTicket.ticketState === "pending_payment"
                  ? tr(
                      "Réglez votre acompte Mobile Money ci-dessus pour activer immédiatement ce QR code d'entrée.",
                      "Complete your Mobile Money payment above to activate this entry QR code right away.",
                    )
                  : tr(
                      "Présentez ce QR code ou le code billet à l'accueil de l'établissement le jour J.",
                      "Present this QR code or ticket code at the host stand upon arrival.",
                    )}
              </p>
            </div>

            <LocalQrCodeBadge
              value={eventTicket.ticketCode}
              size={152}
              downloadFilename={`billet-${eventTicket.ticketCode}.png`}
              caption={eventTicket.ticketCode}
              showDownload
            />
          </div>
        </Card>
      ) : null}

      {/* 2. PRÉ-COMMANDE DE PLATS RATTACHÉE À LA RÉSERVATION */}
      {preorder && (preorder.enabled || preorder.lines.length > 0) ? (
        <Card className="p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                {tr("Carte & Pré-commande", "Menu & Dish Pre-order")}
              </p>
              <h2 className="mt-0.5 text-lg font-bold text-[var(--ros-ink)]">
                {tr(
                  "Gagnez du temps à table : pré-commandez vos plats",
                  "Save time at the table: pre-order your dishes",
                )}
              </h2>
              <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                {tr(
                  "Idéal pour un déjeuner rapide ou une grande tablée. Règlement sur place à l'établissement.",
                  "Ideal for business lunches or group dinners. Settled at the restaurant.",
                )}
              </p>
            </div>

            {preorder.enabled && canModifyPreorder && rawToken ? (
              <ActionButton
                variant="secondary"
                onClick={() => setOpenComposer((v) => !v)}
              >
                {openComposer
                  ? tr("Fermer la carte", "Close menu")
                  : preorder.lines.length > 0
                    ? tr("Modifier ma pré-commande", "Edit my pre-order")
                    : tr("Choisir mes plats à l'avance", "Choose dishes in advance")}
              </ActionButton>
            ) : null}
          </div>

          {feedback ? (
            <div className="mt-3">
              <AlertBanner variant={feedback.type}>{feedback.message}</AlertBanner>
            </div>
          ) : null}

          {/* Résumé actuel */}
          {preorder.lines.length > 0 && !openComposer ? (
            <div className="mt-4 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
              <ul className="divide-y divide-[var(--ros-border)]">
                {preorder.lines.map((line) => (
                  <li
                    key={line.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                  >
                    <div>
                      <span className="font-bold text-[var(--ros-brand-primary)]">
                        {line.quantity}×
                      </span>{" "}
                      <span className="font-semibold text-[var(--ros-ink)]">
                        {line.itemName}
                      </span>
                      {line.guestNote ? (
                        <span className="ml-2 text-xs text-[var(--ros-text-muted)]">
                          ({line.guestNote})
                        </span>
                      ) : null}
                    </div>
                    <span className="font-semibold text-[var(--ros-ink)]">
                      {formatXofPrice(line.lineTotalXof)}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-3 flex items-center justify-between border-t border-[var(--ros-border)] pt-2.5 text-sm font-bold">
                <span className="text-[var(--ros-text-muted)]">
                  {tr("Total estimé carte", "Estimated menu total")}
                </span>
                <span className="text-[var(--ros-brand-primary)]">
                  {formatXofPrice(preorder.estimatedTotalXof)}
                </span>
              </div>
            </div>
          ) : null}

          {/* Sélecteur interactif de plats */}
          {openComposer ? (
            <div className="mt-4 flex flex-col gap-4 border-t border-[var(--ros-border)] pt-4">
              {loadingMenu ? (
                <p className="text-xs text-[var(--ros-text-muted)]">
                  {tr("Chargement de la carte…", "Loading menu…")}
                </p>
              ) : categories.length === 0 ? (
                <p className="text-xs text-[var(--ros-text-muted)]">
                  {tr(
                    "Aucun plat disponible en pré-commande pour le moment.",
                    "No dish currently available for pre-order.",
                  )}
                </p>
              ) : (
                <>
                  {categories.map((cat) => {
                    const availItems = cat.items.filter((i) => i.isAvailable);
                    if (availItems.length === 0) return null;
                    return (
                      <div key={cat.id} className="flex flex-col gap-2">
                        <h3 className="text-sm font-bold text-[var(--ros-ink)]">
                          {isEn && cat.nameEn ? cat.nameEn : cat.nameFr}
                        </h3>
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          {availItems.map((item) => {
                            const qty = quantities[item.id] ?? 0;
                            return (
                              <div
                                key={item.id}
                                className={`flex flex-col justify-between gap-2 rounded-[var(--ros-radius-control)] border p-3 ${
                                  qty > 0
                                    ? "border-[var(--ros-brand-accent)] bg-[var(--ros-surface)]"
                                    : "border-[var(--ros-border)] bg-[var(--ros-bg)]"
                                }`}
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <p className="text-sm font-semibold text-[var(--ros-ink)]">
                                      {isEn && item.nameEn ? item.nameEn : item.nameFr}
                                    </p>
                                    <p className="text-xs font-bold text-[var(--ros-brand-primary)]">
                                      {formatXofPrice(item.priceXof)}
                                    </p>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => adjustQuantity(item.id, -1)}
                                      className="flex h-7 w-7 items-center justify-center rounded-full border border-[var(--ros-border)] bg-[var(--ros-surface)] text-sm font-bold text-[var(--ros-ink)]"
                                      aria-label="Moins"
                                    >
                                      −
                                    </button>
                                    <span className="w-6 text-center text-sm font-bold text-[var(--ros-ink)]">
                                      {qty}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => adjustQuantity(item.id, 1)}
                                      className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--ros-brand-primary)] text-sm font-bold text-white"
                                      aria-label="Plus"
                                    >
                                      +
                                    </button>
                                  </div>
                                </div>

                                {qty > 0 ? (
                                  <FieldInput
                                    id={`preorder-note-${item.id}`}
                                    label={tr("Précision cuisine (cuisson, sauce…)", "Kitchen note")}
                                    placeholder={tr("Ex. Bien cuit, sans piment", "E.g. Well done, no chili")}
                                    value={notes[item.id] ?? ""}
                                    onChange={(e) =>
                                      setNotes((curr) => ({
                                        ...curr,
                                        [item.id]: e.target.value,
                                      }))
                                    }
                                  />
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                    <ActionButton
                      variant="secondary"
                      disabled={saving}
                      onClick={() => setOpenComposer(false)}
                    >
                      {tr("Annuler", "Cancel")}
                    </ActionButton>
                    <ActionButton
                      variant="primary"
                      disabled={saving}
                      onClick={() => void handleSavePreorder()}
                    >
                      {saving
                        ? tr("Enregistrement…", "Saving…")
                        : tr("Enregistrer ma pré-commande", "Save my pre-order")}
                    </ActionButton>
                  </div>
                </>
              )}
            </div>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
