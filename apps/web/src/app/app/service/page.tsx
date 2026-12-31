"use client";

import { AppShellL02, TOGGLE_SIDEBAR_EVENT } from "@/components/AppShellL02";
import { CameraQrScannerModal } from "@/components/CameraQrScannerModal";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { LiveServiceSpatial2DFloor } from "@/components/LiveServiceSpatial2DFloor";
import { useMeSession } from "@/hooks/useMeSession";
import { reassignReservation, transitionReservation } from "@/lib/api-client";
import { getIntlLocale, useI18n } from "@/lib/i18n";
import type {
  LiveFloorTableItemDto,
  LiveServiceReservationCardDto,
  LiveServiceSnapshotData,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  FieldInput,
  LoadingSkeleton,
  NeutralBadge,
  PageHeader,
  StatusBadge,
} from "@ros/ui";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

function formatShortTime(iso: string, timeZone: string, locale: "fr" | "en"): string {
  try {
    return new Intl.DateTimeFormat(getIntlLocale(locale), {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso.slice(11, 16);
  }
}

export default function LiveServiceTabletPage() {
  const { me, loading: meLoading } = useMeSession();
  const { locale, tr } = useI18n();
  const restaurantId = me?.activeRestaurantId ?? null;

  const [snapshot, setSnapshot] = useState<LiveServiceSnapshotData | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [selectedZoneId, setSelectedZoneId] = useState<string>("all");
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [floorViewMode, setFloorViewMode] = useState<"spatial2d" | "grid">("spatial2d");
  const [draggingReservationId, setDraggingReservationId] = useState<string | null>(null);
  const [placingReservationId, setPlacingReservationId] = useState<string | null>(null);
  const [gridDragOverTableId, setGridDragOverTableId] = useState<string | null>(null);
  const [seatOnDrop, setSeatOnDrop] = useState<boolean>(false);

  // Walk-in Express (2 s)
  const [walkInPartySize, setWalkInPartySize] = useState<number>(2);
  const [walkInGuestName, setWalkInGuestName] = useState("");
  const [walkInPhone, setWalkInPhone] = useState("");

  // Barre de scan / saisie code ROS-, EVT- ou PASS-
  const [quickCode, setQuickCode] = useState("");
  const [qrModalOpen, setQrModalOpen] = useState(false);

  // Clôture d'addition rapide POS (A5 — alimente le ticket moyen CRM)
  const [closeBillXof, setCloseBillXof] = useState("");

  const [feedback, setFeedback] = useState<{
    type: "success" | "danger";
    message: string;
  } | null>(null);

  const loadSnapshot = useCallback(
    async (silent = false) => {
      if (!restaurantId) return;
      if (!silent) setLoading(true);
      try {
        const res = await fetch(`/api/v1/restaurants/${restaurantId}/live-service`, {
          cache: "no-store",
        });
        const json = (await res.json().catch(() => ({}))) as {
          data?: LiveServiceSnapshotData;
          error?: { message?: string };
        };
        if (!res.ok || !json.data) {
          throw new Error(json.error?.message ?? "Impossible de charger le service en direct.");
        }
        setSnapshot(json.data);
      } catch (err) {
        if (!silent) {
          setFeedback({
            type: "danger",
            message: err instanceof Error ? err.message : "Erreur réseau.",
          });
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [restaurantId],
  );

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = window.localStorage.getItem("ros-live-floor-view");
    if (saved === "spatial2d" || saved === "grid") {
      setFloorViewMode(saved);
    } else if (window.matchMedia?.("(max-width: 639px)").matches) {
      setFloorViewMode("grid");
    }
  }, []);

  function handleChangeFloorViewMode(next: "spatial2d" | "grid") {
    setFloorViewMode(next);
    if (typeof window !== "undefined") {
      window.localStorage.setItem("ros-live-floor-view", next);
    }
  }

  useEffect(() => {
    if (!autoRefresh || !restaurantId) return;
    const id = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      void loadSnapshot(true);
    }, 8_000);
    const onVisChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void loadSnapshot(true);
      }
    };
    document.addEventListener("visibilitychange", onVisChange);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisChange);
    };
  }, [autoRefresh, restaurantId, loadSnapshot]);

  const visibleTables = useMemo(() => {
    if (!snapshot) return [];
    if (selectedZoneId === "all") return snapshot.tables;
    return snapshot.tables.filter((t) => t.zoneId === selectedZoneId);
  }, [snapshot, selectedZoneId]);

  const selectedTable: LiveFloorTableItemDto | null = useMemo(
    () => snapshot?.tables.find((t) => t.id === selectedTableId) ?? null,
    [snapshot, selectedTableId],
  );

  const reservationById = useMemo(() => {
    const map = new Map<string, LiveServiceReservationCardDto>();
    for (const r of snapshot?.reservations ?? []) {
      map.set(r.id, r);
    }
    return map;
  }, [snapshot]);

  const selectedTableReservation = useMemo(() => {
    if (!selectedTable?.activeReservationId) return null;
    return reservationById.get(selectedTable.activeReservationId) ?? null;
  }, [selectedTable, reservationById]);

  const upcomingList = useMemo(
    () =>
      (snapshot?.reservations ?? []).filter(
        (r) =>
          r.state === "confirmed" ||
          r.state === "checked_in" ||
          r.state === "pending",
      ),
    [snapshot],
  );

  const seatedList = useMemo(
    () => (snapshot?.reservations ?? []).filter((r) => r.state === "seated"),
    [snapshot],
  );

  async function handleQuickWalkIn(targetTableId?: string) {
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/live-service/walk-in`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            partySize: walkInPartySize,
            tableId: targetTableId,
            guestName: walkInGuestName.trim() || undefined,
            guestPhone: walkInPhone.trim() || null,
          }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { tableLabel: string; guestName: string; partySize: number };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Impossible d'installer ce passage.");
      }
      setWalkInGuestName("");
      setWalkInPhone("");
      await loadSnapshot();
      setFeedback({
        type: "success",
        message: tr(
          `Passage installé ✓ — ${json.data.guestName} (${json.data.partySize} couverts) sur ${json.data.tableLabel}.`,
          `Walk-in seated ✓ — ${json.data.guestName} (${json.data.partySize} guests) at ${json.data.tableLabel}.`,
        ),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function submitCheckInCode(rawCode: string) {
    const clean = rawCode.trim().toUpperCase();
    if (!restaurantId || !clean) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/live-service/check-in-code`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            code: clean,
            seatImmediately: false,
          }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { message: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Code introuvable.");
      }
      setQuickCode("");
      await loadSnapshot();
      setFeedback({ type: "success", message: json.data.message });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur check-in.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleQuickCodeScan(e: FormEvent) {
    e.preventDefault();
    await submitCheckInCode(quickCode);
  }

  async function handleReservationAction(
    reservationId: string,
    expectedVersion: number,
    action: "confirm" | "check-in" | "seat" | "complete" | "no-show",
  ) {
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await transitionReservation(restaurantId, reservationId, action, {
        expectedVersion,
      });
      await loadSnapshot();
      setFeedback({
        type: "success",
        message:
          action === "complete"
            ? tr(
                "Table libérée et service clôturé ✓",
                "Table released and service completed ✓",
              )
            : action === "seat"
              ? tr("Client installé à table ✓", "Guest seated ✓")
              : tr("Statut mis à jour ✓", "Status updated ✓"),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Transition refusée.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseBillAndReleaseTable(reservationId: string) {
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const amount = Number(closeBillXof);
      if (Number.isFinite(amount) && amount > 0) {
        const res = await fetch(`/api/v1/restaurants/${restaurantId}/pos-bills`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            reservationId,
            amountXof: Math.round(amount),
            paymentChannel: "mixed",
            completeReservation: true,
          }),
        });
        if (!res.ok) {
          const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
          throw new Error(json.error?.message ?? "Clôture d'addition impossible.");
        }
        setCloseBillXof("");
        await loadSnapshot();
        setFeedback({
          type: "success",
          message: tr(
            `Addition de ${Math.round(amount).toLocaleString("fr-FR")} FCFA enregistrée dans le CRM et table libérée ✓`,
            `Bill of ${Math.round(amount).toLocaleString("fr-FR")} XOF recorded in CRM and table released ✓`,
          ),
        });
        return;
      }
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur POS.",
      });
    } finally {
      setBusy(false);
    }
  }

  const activePlacementReservation = useMemo(() => {
    const targetId = draggingReservationId ?? placingReservationId;
    if (!targetId) return null;
    return reservationById.get(targetId) ?? null;
  }, [draggingReservationId, placingReservationId, reservationById]);

  async function handleSetOnlinePause(
    mode: "pause_30m" | "pause_60m" | "pause_end_of_day" | "resume",
  ) {
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/live-service/online-pause`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { active: boolean; pausedUntil: string | null };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(
          json.error?.message ?? "Impossible de modifier l'état des réservations en ligne.",
        );
      }
      await loadSnapshot();
      const tz = snapshot?.restaurant.timezone ?? "Africa/Abidjan";
      setFeedback({
        type: "success",
        message:
          json.data.active && json.data.pausedUntil
            ? tr(
                `⏸ Réservations en ligne suspendues jusqu'à ${formatShortTime(json.data.pausedUntil, tz, locale)} ✓ (les passages Walk-in restent actifs).`,
                `⏸ Online bookings paused until ${formatShortTime(json.data.pausedUntil, tz, locale)} ✓ (Walk-ins remain active).`,
              )
            : tr(
                "▶ Réservations en ligne rouvertes immédiatement ✓",
                "▶ Online bookings resumed immediately ✓",
              ),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur réseau.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handlePlaceReservationOnTable(
    reservationId: string,
    targetTable: LiveFloorTableItemDto,
  ) {
    if (!restaurantId) return;
    const res = reservationById.get(reservationId);
    if (!res) return;

    setDraggingReservationId(null);
    setPlacingReservationId(null);
    setGridDragOverTableId(null);
    setBusy(true);
    setFeedback(null);

    try {
      let currentVersion = res.version;
      let currentState = res.state;
      const alreadyOnTarget =
        res.tableIds.length === 1 && res.tableIds[0] === targetTable.id;

      if (currentState === "pending") {
        const confirmed = await transitionReservation(
          restaurantId,
          res.id,
          "confirm",
          { expectedVersion: currentVersion },
        );
        currentVersion = confirmed.version;
        currentState = confirmed.state;
      }

      if (!alreadyOnTarget) {
        const reassigned = await reassignReservation(restaurantId, res.id, {
          expectedVersion: currentVersion,
          tableId: targetTable.id,
        });
        currentVersion = reassigned.version;
      }

      if (seatOnDrop && (currentState === "confirmed" || currentState === "checked_in")) {
        await transitionReservation(restaurantId, res.id, "seat", {
          expectedVersion: currentVersion,
        });
      }

      setSelectedTableId(targetTable.id);
      await loadSnapshot();
      setFeedback({
        type: "success",
        message: seatOnDrop
          ? tr(
              `${res.guestName} (${res.partySize}p) affecté(e) et installé(e) sur ${targetTable.label} ✓`,
              `${res.guestName} (${res.partySize}g) assigned & seated at ${targetTable.label} ✓`,
            )
          : tr(
              `${res.guestName} (${res.partySize}p) placé(e) sur ${targetTable.label} ✓`,
              `${res.guestName} (${res.partySize}g) placed on ${targetTable.label} ✓`,
            ),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message:
          err instanceof Error
            ? err.message
            : tr("Placement impossible sur cette table.", "Unable to place on this table."),
      });
    } finally {
      setBusy(false);
    }
  }

  function handleTableTapOrSelect(table: LiveFloorTableItemDto) {
    if (placingReservationId) {
      void handlePlaceReservationOnTable(placingReservationId, table);
      return;
    }
    setSelectedTableId(table.id);
  }

  async function handleAssignAndSeatOnSelectedTable(
    reservationId: string,
    expectedVersion: number,
  ) {
    if (!restaurantId || !selectedTable) return;
    setBusy(true);
    setFeedback(null);
    try {
      await reassignReservation(restaurantId, reservationId, {
        expectedVersion,
        tableId: selectedTable.id,
      });
      await loadSnapshot();
      setFeedback({
        type: "success",
        message: tr(
          `Réservation affectée à ${selectedTable.label} ✓`,
          `Booking assigned to ${selectedTable.label} ✓`,
        ),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Affectation impossible.",
      });
    } finally {
      setBusy(false);
    }
  }

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4 p-6">
        <Card className="flex flex-col gap-3 p-5">
          <LoadingSkeleton className="h-6 w-52" />
          <LoadingSkeleton className="h-4 w-72 max-w-full" />
        </Card>
      </div>
    );
  }

  return (
    <AppShellL02 me={me}>
      <div className="flex flex-col gap-5">
        <PageHeader
          eyebrow={tr("Vague 4 · Cockpit Hôtesse & Maître d'Hôtel", "Wave 4 · Host & Maître d' Cockpit")}
          title={tr("Service en Direct (Mode Tablette)", "Live Floor Service (Tablet Mode)")}
          description={tr(
            "Pilotez votre salle en temps réel : installez un client de passage en 2 secondes, scannez les billets QR (EVT-… / ROS-…), visualisez la rotation des tables et repérez immédiatement les VIP, allergies et pré-commandes.",
            "Run your dining room in real time: seat walk-ins in 2 seconds, check in QR codes (EVT-… / ROS-…), monitor table turn times, and spot VIPs, allergies & pre-orders instantly.",
          )}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <ActionButton
                variant="secondary"
                onClick={() => window.dispatchEvent(new CustomEvent(TOGGLE_SIDEBAR_EVENT))}
              >
                {tr("⛶ Plein écran salle", "⛶ Full-screen floor")}
              </ActionButton>
              <ActionButton
                variant="secondary"
                onClick={() => setAutoRefresh((v) => !v)}
              >
                {autoRefresh
                  ? tr("● Direct auto (8 s)", "● Live auto (8s)")
                  : tr("Direct en pause", "Auto-refresh paused")}
              </ActionButton>
              <ActionButton
                variant="secondary"
                disabled={loading || busy}
                onClick={() => void loadSnapshot()}
              >
                {tr("Actualiser", "Refresh")}
              </ActionButton>
            </div>
          }
        />

        <FloatingFeedbackToast
          variant={feedback?.type ?? "success"}
          message={feedback?.message ?? null}
          onDismiss={() => setFeedback(null)}
        />

        {loading && !snapshot ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
            <LoadingSkeleton className="h-24" />
            <LoadingSkeleton className="h-24" />
            <LoadingSkeleton className="h-24" />
            <LoadingSkeleton className="h-24" />
            <LoadingSkeleton className="h-24" />
            <LoadingSkeleton className="h-24" />
          </div>
        ) : !snapshot ? (
          <AlertBanner variant="danger">
            {tr("Impossible de charger l'état de la salle.", "Unable to load live floor snapshot.")}
          </AlertBanner>
        ) : (
          <>
            {/* Barre « Coup de feu » : Stop-Booking 1-tap des réservations en ligne */}
            {snapshot.permissions.canManageOnlinePause !== false ? (
              <Card
                className={
                  snapshot.onlineBookingPause?.active
                    ? "border-[var(--ros-brand-primary)] bg-[var(--ros-brand-cream)] p-3.5"
                    : "p-3.5"
                }
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                        snapshot.onlineBookingPause?.active
                          ? "bg-[#FF8604]"
                          : "bg-[var(--ros-success)]"
                      }`}
                    />
                    <div>
                      <p className="text-xs font-extrabold text-[var(--ros-ink)] sm:text-sm">
                        {snapshot.onlineBookingPause?.active &&
                        snapshot.onlineBookingPause.pausedUntil
                          ? tr(
                              `⏸ Réservations en ligne en pause jusqu'à ${formatShortTime(
                                snapshot.onlineBookingPause.pausedUntil,
                                snapshot.restaurant.timezone,
                                locale,
                              )}`,
                              `⏸ Online bookings paused until ${formatShortTime(
                                snapshot.onlineBookingPause.pausedUntil,
                                snapshot.restaurant.timezone,
                                locale,
                              )}`,
                            )
                          : tr(
                              "Réservations en ligne ouvertes",
                              "Online bookings open",
                            )}
                      </p>
                      <p className="text-[11px] text-[var(--ros-text-muted)]">
                        {snapshot.onlineBookingPause?.active
                          ? tr(
                              "Cuisine ou salle débordée : aucun nouveau créneau Internet immédiat n'est pris. Les passages Walk-in restent actifs.",
                              "Rush mode active: immediate web bookings are held while Walk-ins remain active.",
                            )
                          : tr(
                              "Urgence coup de feu : suspendez les réservations Internet en 1 clic sans toucher à vos horaires habituels.",
                              "Rush emergency: pause incoming online bookings in 1 tap without altering your regular schedules.",
                            )}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {snapshot.onlineBookingPause?.active ? (
                      <>
                        <ActionButton
                          variant="primary"
                          className="min-h-[34px] px-3 py-1 text-xs"
                          disabled={busy}
                          onClick={() => void handleSetOnlinePause("resume")}
                        >
                          {tr("▶ Rouvrir en ligne maintenant", "▶ Resume online now")}
                        </ActionButton>
                        <ActionButton
                          variant="secondary"
                          className="min-h-[34px] px-2.5 py-1 text-xs"
                          disabled={busy}
                          onClick={() => void handleSetOnlinePause("pause_end_of_day")}
                        >
                          {tr("⛔ Jusqu'à fin de soirée", "⛔ Until end of night")}
                        </ActionButton>
                      </>
                    ) : (
                      <>
                        <ActionButton
                          variant="secondary"
                          className="min-h-[34px] px-2.5 py-1 text-xs"
                          disabled={busy}
                          onClick={() => void handleSetOnlinePause("pause_30m")}
                        >
                          {tr("⏸ Pause 30 min", "⏸ Pause 30m")}
                        </ActionButton>
                        <ActionButton
                          variant="secondary"
                          className="min-h-[34px] px-2.5 py-1 text-xs"
                          disabled={busy}
                          onClick={() => void handleSetOnlinePause("pause_60m")}
                        >
                          {tr("⏸ Pause 1 h", "⏸ Pause 1h")}
                        </ActionButton>
                        <ActionButton
                          variant="secondary"
                          className="min-h-[34px] px-2.5 py-1 text-xs"
                          disabled={busy}
                          onClick={() => void handleSetOnlinePause("pause_end_of_day")}
                        >
                          {tr("⛔ Fermer la soirée en ligne", "⛔ Close night online")}
                        </ActionButton>
                      </>
                    )}
                  </div>
                </div>
              </Card>
            ) : null}

            {/* Bandeau KPI Temps Réel */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Card className="bg-[#0F0F10] p-3.5 text-white">
                <p className="text-[11px] font-semibold text-[#FFA33A] uppercase">
                  {tr("Couverts en salle", "Seated guests")}
                </p>
                <p className="mt-1 text-2xl font-bold text-white">
                  {snapshot.kpis.seatedGuests}
                </p>
              </Card>
              <Card className="p-3.5">
                <p className="text-[11px] font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("Tables occupées", "Occupied tables")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-ink)]">
                  {snapshot.kpis.seatedTables}
                </p>
              </Card>
              <Card className="p-3.5">
                <p className="text-[11px] font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("Tables libres", "Free tables")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-success)]">
                  {snapshot.kpis.freeTables}
                </p>
              </Card>
              <Card className="p-3.5">
                <p className="text-[11px] font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("Arrivées attendues", "Upcoming arrivals")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-ink)]">
                  {snapshot.kpis.upcomingArrivals}
                </p>
              </Card>
              <Card className="p-3.5">
                <p className="text-[11px] font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("VIP & Allergies", "VIP & Allergies")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-brand-primary)]">
                  {snapshot.kpis.vipOrAllergyAlerts}
                </p>
              </Card>
              <Card className="p-3.5">
                <p className="text-[11px] font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("Liste d'attente", "Waitlist")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-ink)]">
                  {snapshot.kpis.waitingListCount}
                </p>
              </Card>
            </div>

            {/* Barre tactile Express : Walk-in 2s + Check-in Billet / Référence QR */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <Card className="p-4 lg:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-[var(--ros-ink)]">
                    {tr(
                      "⚡ Client de passage (Walk-in Express en 1 tap)",
                      "⚡ Express Walk-in Seating (1-tap)",
                    )}
                  </h2>
                  <span className="text-xs text-[var(--ros-text-muted)]">
                    {tr(
                      "Choisissez le nombre de couverts puis cliquez « Installer auto » ou touchez une table libre.",
                      "Pick party size then tap 'Auto-seat' or tap any free table below.",
                    )}
                  </span>
                </div>

                <div className="mt-3 flex flex-wrap items-end gap-3">
                  <div>
                    <p className="mb-1 text-[11px] font-semibold text-[var(--ros-text-muted)] uppercase">
                      {tr("Couverts", "Guests")}
                    </p>
                    <div className="flex items-center gap-1.5">
                      {[1, 2, 3, 4, 6, 8].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setWalkInPartySize(n)}
                          className={`flex h-10 w-10 items-center justify-center rounded-[var(--ros-radius-control)] text-sm font-bold transition ${
                            walkInPartySize === n
                              ? "bg-[var(--ros-brand-primary)] text-white shadow-xs"
                              : "border border-[var(--ros-border)] bg-[var(--ros-bg)] text-[var(--ros-ink)]"
                          }`}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="min-w-[160px] flex-1">
                    <FieldInput
                      id="walkin-name"
                      label={tr("Nom (optionnel)", "Name (optional)")}
                      placeholder={tr("Ex. M. Kouassi", "E.g. Mr. Kouassi")}
                      value={walkInGuestName}
                      onChange={(e) => setWalkInGuestName(e.target.value)}
                    />
                  </div>

                  <div className="min-w-[150px] flex-1">
                    <FieldInput
                      id="walkin-phone"
                      label={tr("Téléphone (optionnel)", "Phone (optional)")}
                      placeholder="+225…"
                      value={walkInPhone}
                      onChange={(e) => setWalkInPhone(e.target.value)}
                    />
                  </div>

                  <ActionButton
                    variant="primary"
                    disabled={
                      !snapshot.permissions.canCreateWalkIn ||
                      busy ||
                      snapshot.kpis.freeTables === 0
                    }
                    onClick={() => void handleQuickWalkIn()}
                  >
                    {tr(
                      `Installer ${walkInPartySize} pers. auto →`,
                      `Auto-seat ${walkInPartySize} guests →`,
                    )}
                  </ActionButton>
                </div>
              </Card>

              <Card className="p-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-[var(--ros-ink)]">
                    {tr("Check-in QR / Référence", "QR / Code Check-in")}
                  </h2>
                  <ActionButton
                    variant="accent"
                    className="min-h-[34px] px-3 py-1 text-xs"
                    disabled={!snapshot.permissions.canSeatAndCheckIn || busy}
                    onClick={() => setQrModalOpen(true)}
                  >
                    {tr("📷 Scanner QR", "📷 Scan QR")}
                  </ActionButton>
                </div>
                <form
                  onSubmit={(e) => void handleQuickCodeScan(e)}
                  className="mt-2.5 flex items-end gap-2"
                >
                  <div className="flex-1">
                    <FieldInput
                      id="live-checkin-code"
                      label={tr("Code ROS-… ou Billet EVT-…", "ROS-… or EVT-… code")}
                      placeholder="ROS-… / EVT-…"
                      value={quickCode}
                      disabled={!snapshot.permissions.canSeatAndCheckIn || busy}
                      onChange={(e) => setQuickCode(e.target.value.toUpperCase())}
                    />
                  </div>
                  <ActionButton
                    type="submit"
                    variant="primary"
                    disabled={
                      !snapshot.permissions.canSeatAndCheckIn ||
                      busy ||
                      !quickCode.trim()
                    }
                  >
                    {tr("Valider", "Check in")}
                  </ActionButton>
                </form>
              </Card>

              <CameraQrScannerModal
                open={qrModalOpen}
                onClose={() => setQrModalOpen(false)}
                onCodeDetected={(code) => {
                  setQrModalOpen(false);
                  setQuickCode(code);
                  void submitCheckInCode(code);
                }}
              />
            </div>

            {/* Cockpit principal : Plan de salle tactile 2D + Détail table & File des arrivées */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              {/* Plan de salle tactile (ouvert à toutes les formules Starter/Pro/Premium) */}
              <Card className="flex flex-col gap-4 p-5 lg:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSelectedZoneId("all")}
                      className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                        selectedZoneId === "all"
                          ? "bg-[var(--ros-action-primary-bg)] text-[var(--ros-action-primary-text)]"
                          : "border border-[var(--ros-border)] bg-[var(--ros-bg)] text-[var(--ros-ink)]"
                      }`}
                    >
                      {tr("Toutes les zones", "All zones")}
                    </button>
                    {snapshot.zones.map((z) => (
                      <button
                        key={z.id}
                        type="button"
                        onClick={() => setSelectedZoneId(z.id)}
                        className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                          selectedZoneId === z.id
                            ? "bg-[var(--ros-action-primary-bg)] text-[var(--ros-action-primary-text)]"
                            : "border border-[var(--ros-border)] bg-[var(--ros-bg)] text-[var(--ros-ink)]"
                        }`}
                      >
                        {z.name}
                      </button>
                    ))}
                  </div>

                    {/* Légende visuelle + Bascule Plan 2D Spatial / Grille */}
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex flex-wrap items-center gap-2.5 text-[11px] font-semibold text-[var(--ros-text-muted)]">
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2.5 w-2.5 rounded-full bg-[var(--ros-success)]" />
                        {tr("Libre", "Free")}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2.5 w-2.5 rounded-full bg-[var(--ros-brand-accent)]" />
                        {tr("Installée", "Seated")}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2.5 w-2.5 rounded-full bg-[#2563EB]" />
                        {tr("Arrivée / Réservée", "Upcoming")}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2.5 w-2.5 rounded-full bg-[var(--ros-danger)]" />
                        {tr("Bloquée", "Blocked")}
                      </span>
                    </div>

                    <div
                      role="group"
                      aria-label={tr("Mode d'affichage de la salle", "Floor view mode")}
                      className="inline-flex rounded-[10px] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-0.5"
                    >
                      <button
                        type="button"
                        aria-pressed={floorViewMode === "spatial2d"}
                        onClick={() => handleChangeFloorViewMode("spatial2d")}
                        className={`rounded-[8px] px-2.5 py-1 text-xs font-bold transition ${
                          floorViewMode === "spatial2d"
                            ? "bg-[#0F0F10] text-[#FFA33A] shadow-xs"
                            : "text-[var(--ros-text-muted)] hover:text-[var(--ros-ink)]"
                        }`}
                      >
                        {tr("⊞ Plan 2D", "⊞ 2D Map")}
                      </button>
                      <button
                        type="button"
                        aria-pressed={floorViewMode === "grid"}
                        onClick={() => handleChangeFloorViewMode("grid")}
                        className={`rounded-[8px] px-2.5 py-1 text-xs font-bold transition ${
                          floorViewMode === "grid"
                            ? "bg-[#0F0F10] text-[#FFA33A] shadow-xs"
                            : "text-[var(--ros-text-muted)] hover:text-[var(--ros-ink)]"
                        }`}
                      >
                        {tr("☷ Grille", "☷ Grid")}
                      </button>
                    </div>

                    <Link
                      href="/app/salle"
                      className="inline-flex min-h-[30px] items-center rounded-[8px] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-2.5 py-1 text-xs font-bold text-[var(--ros-ink)] transition hover:border-[var(--ros-brand-primary)] hover:text-[var(--ros-brand-primary)]"
                    >
                      {tr("✎ Éditer le plan", "✎ Edit floor")}
                    </Link>
                  </div>
                </div>

                {/* Bannière interactive quand une réservation est en cours de placement (tactile ou glisser-déposer) */}
                {activePlacementReservation ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[#FF8604] bg-[#FF8604]/12 px-3.5 py-2 text-xs font-semibold text-[var(--ros-ink)]">
                    <span>
                      {tr(
                        `⇥ Touchez ou déposez sur une table pour placer ${activePlacementReservation.guestName} (${activePlacementReservation.partySize} pers.)`,
                        `⇥ Tap or drop onto a table to place ${activePlacementReservation.guestName} (${activePlacementReservation.partySize} guests)`,
                      )}
                    </span>
                    {placingReservationId ? (
                      <button
                        type="button"
                        onClick={() => setPlacingReservationId(null)}
                        className="rounded bg-[var(--ros-surface)] px-2 py-0.5 text-xs font-bold text-[var(--ros-ink)] hover:opacity-80"
                      >
                        {tr("Annuler", "Cancel")}
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {visibleTables.length === 0 ? (
                  <div className="rounded-[var(--ros-radius-control)] border border-dashed border-[var(--ros-border)] p-8 text-center text-sm text-[var(--ros-text-muted)]">
                    {tr(
                      "Aucune table active dans cette zone. Configurez vos tables dans « Salle & tables ».",
                      "No active tables in this zone. Configure your tables in 'Floor & tables'.",
                    )}
                  </div>
                ) : floorViewMode === "spatial2d" ? (
                  <LiveServiceSpatial2DFloor
                    zones={snapshot.zones}
                    tables={visibleTables}
                    selectedZoneId={selectedZoneId}
                    selectedTableId={selectedTableId}
                    reservationById={reservationById}
                    timezone={snapshot.restaurant.timezone}
                    activePlacementReservation={activePlacementReservation}
                    onSelectTable={handleTableTapOrSelect}
                    onDropReservationOnTable={(resId, tbl) =>
                      void handlePlaceReservationOnTable(resId, tbl)
                    }
                  />
                ) : (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                    {visibleTables.map((table) => {
                      const activeRes = table.activeReservationId
                        ? reservationById.get(table.activeReservationId)
                        : null;
                      const isSelected = selectedTableId === table.id;
                      const isDragTarget = gridDragOverTableId === table.id;
                      const hasAlert =
                        activeRes &&
                        (activeRes.crmTags.includes("vip") ||
                          activeRes.crmTags.includes("allergies") ||
                          Boolean(activeRes.dietaryNotes) ||
                          activeRes.preorderItemsCount > 0);

                      let toneClasses =
                        "border-[var(--ros-success)]/40 bg-[var(--ros-bg)] hover:border-[var(--ros-success)]";
                      if (table.liveStatus === "seated") {
                        toneClasses =
                          "border-[#FF8604] bg-[#FF8604]/12 hover:bg-[#FF8604]/18";
                      } else if (
                        table.liveStatus === "checked_in" ||
                        table.liveStatus === "upcoming"
                      ) {
                        toneClasses =
                          "border-[#2563EB]/50 bg-[#2563EB]/10 hover:border-[#2563EB]";
                      } else if (table.liveStatus === "blocked") {
                        toneClasses =
                          "border-[var(--ros-danger)]/45 bg-[var(--ros-danger)]/8 opacity-80";
                      }

                      return (
                        <button
                          key={table.id}
                          type="button"
                          onClick={() => handleTableTapOrSelect(table)}
                          onDragOver={(ev) => {
                            ev.preventDefault();
                            ev.dataTransfer.dropEffect = "move";
                            if (gridDragOverTableId !== table.id) {
                              setGridDragOverTableId(table.id);
                            }
                          }}
                          onDragLeave={() => {
                            if (gridDragOverTableId === table.id) {
                              setGridDragOverTableId(null);
                            }
                          }}
                          onDrop={(ev) => {
                            ev.preventDefault();
                            setGridDragOverTableId(null);
                            const droppedId =
                              ev.dataTransfer.getData("application/x-ros-reservation-id") ||
                              ev.dataTransfer.getData("text/plain");
                            if (droppedId) {
                              void handlePlaceReservationOnTable(droppedId, table);
                            }
                          }}
                          className={`flex min-h-[118px] flex-col justify-between rounded-[16px] border-2 p-3.5 text-left transition ${toneClasses} ${
                            isDragTarget
                              ? "ring-2 ring-[#FF8604]"
                              : isSelected
                                ? "ring-2 ring-[var(--ros-ink)]"
                                : ""
                          } ${table.shape === "round" ? "rounded-[28px]" : ""}`}
                        >
                          <div className="flex w-full items-start justify-between gap-1">
                            <div>
                              <span className="text-base font-extrabold text-[var(--ros-ink)]">
                                {table.label}
                              </span>
                              <span className="ml-1.5 text-[11px] font-medium text-[var(--ros-text-muted)]">
                                {table.maxCapacity}p
                              </span>
                            </div>
                            {table.liveStatus === "seated" &&
                            table.elapsedSeatedMinutes !== null ? (
                              <span className="rounded-full bg-[#0F0F10] px-2 py-0.5 text-[11px] font-bold text-[#FFA33A]">
                                {table.elapsedSeatedMinutes} min
                              </span>
                            ) : hasAlert ? (
                              <span className="rounded-full bg-[var(--ros-brand-primary)] px-1.5 py-0.5 text-[10px] font-bold text-white">
                                ★
                              </span>
                            ) : null}
                          </div>

                          <div className="mt-2">
                            {table.liveStatus === "free" ? (
                              <>
                                <p className="text-xs font-semibold text-[var(--ros-success)]">
                                  {table.nextReservationAt
                                    ? tr(
                                        `Libre jusqu'à ${formatShortTime(
                                          table.nextReservationAt,
                                          snapshot.restaurant.timezone,
                                          locale,
                                        )}`,
                                        `Free until ${formatShortTime(
                                          table.nextReservationAt,
                                          snapshot.restaurant.timezone,
                                          locale,
                                        )}`,
                                      )
                                    : tr("Libre", "Free")}
                                </p>
                                {table.nextReservationAt ? (
                                  <p className="truncate text-[11px] text-[var(--ros-text-muted)]">
                                    {tr("Prochain service :", "Next booking:")}{" "}
                                    {formatShortTime(
                                      table.nextReservationAt,
                                      snapshot.restaurant.timezone,
                                      locale,
                                    )}
                                    {table.nextReservationPartySize
                                      ? ` (${table.nextReservationPartySize}p)`
                                      : ""}
                                  </p>
                                ) : null}
                              </>
                            ) : table.liveStatus === "blocked" ? (
                              <p className="truncate text-xs font-semibold text-[var(--ros-danger)]">
                                {table.blockReason ?? tr("Bloquée", "Blocked")}
                              </p>
                            ) : activeRes ? (
                              <>
                                <p className="truncate text-xs font-bold text-[var(--ros-ink)]">
                                  {activeRes.guestName} ({activeRes.partySize}p)
                                </p>
                                <p className="truncate text-[11px] text-[var(--ros-text-muted)]">
                                  {table.liveStatus === "seated"
                                    ? tr("Installé", "Seated")
                                    : `${formatShortTime(
                                        activeRes.startsAt,
                                        snapshot.restaurant.timezone,
                                        locale,
                                      )}`}
                                  {activeRes.preorderItemsCount > 0
                                    ? ` · 🍽 ${activeRes.preorderItemsCount}`
                                    : ""}
                                </p>
                              </>
                            ) : null}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </Card>

              {/* Panneau contextuel Table sélectionnée + File d'accueil */}
              <div className="flex flex-col gap-4">
                {selectedTable ? (
                  <Card className="border-[var(--ros-brand-primary)]/40 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-[11px] font-semibold text-[var(--ros-brand-primary)] uppercase">
                          {selectedTable.zoneName}
                        </p>
                        <h3 className="text-lg font-bold text-[var(--ros-ink)]">
                          {selectedTable.label} · {selectedTable.minCapacity}–
                          {selectedTable.maxCapacity} {tr("pers.", "guests")}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedTableId(null)}
                        className="text-xs font-semibold text-[var(--ros-text-muted)] hover:text-[var(--ros-ink)]"
                      >
                        ✕
                      </button>
                    </div>

                    {selectedTable.liveStatus === "free" ? (
                      <div className="mt-3 flex flex-col gap-2.5">
                        <p className="text-xs text-[var(--ros-text-muted)]">
                          {selectedTable.nextReservationAt
                            ? tr(
                                `Cette table est libre jusqu'à ${formatShortTime(
                                  selectedTable.nextReservationAt,
                                  snapshot.restaurant.timezone,
                                  locale,
                                )} (réservée ensuite${
                                  selectedTable.nextReservationPartySize
                                    ? ` pour ${selectedTable.nextReservationPartySize} pers.`
                                    : ""
                                }).`,
                                `This table is free until ${formatShortTime(
                                  selectedTable.nextReservationAt,
                                  snapshot.restaurant.timezone,
                                  locale,
                                )} (booked afterwards${
                                  selectedTable.nextReservationPartySize
                                    ? ` for ${selectedTable.nextReservationPartySize} guests`
                                    : ""
                                }).`,
                              )
                            : tr(
                                "Cette table est libre immédiatement pour toute la soirée.",
                                "This table is free right now with no later booking tonight.",
                              )}
                        </p>
                        {snapshot.permissions.canCreateWalkIn ? (
                          <ActionButton
                            variant="primary"
                            disabled={busy}
                            onClick={() => void handleQuickWalkIn(selectedTable.id)}
                          >
                            {tr(
                              `⚡ Installer un passage (${walkInPartySize} pers.) ici`,
                              `⚡ Seat walk-in (${walkInPartySize} guests) here`,
                            )}
                          </ActionButton>
                        ) : null}
                      </div>
                    ) : selectedTableReservation ? (
                      <div className="mt-3 flex flex-col gap-2.5">
                        <div className="rounded-[var(--ros-radius-control)] bg-[var(--ros-bg)] p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold text-[var(--ros-ink)]">
                              {selectedTableReservation.guestName}
                            </span>
                            <NeutralBadge>
                              {selectedTableReservation.partySize} {tr("pers.", "guests")}
                            </NeutralBadge>
                          </div>
                          <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                            {selectedTableReservation.publicReference} ·{" "}
                            {formatShortTime(
                              selectedTableReservation.startsAt,
                              snapshot.restaurant.timezone,
                              locale,
                            )}
                          </p>

                          {/* Alertes CRM VIP / Allergies / Pré-commande / Billet */}
                          {selectedTableReservation.crmTags.length > 0 ? (
                            <div className="mt-2 flex flex-wrap gap-1">
                              {selectedTableReservation.crmTags.map((tag) => (
                                <StatusBadge
                                  key={tag}
                                  variant={tag === "allergies" ? "danger" : "pending"}
                                >
                                  {tag.toUpperCase()}
                                </StatusBadge>
                              ))}
                            </div>
                          ) : null}

                          {selectedTableReservation.dietaryNotes ? (
                            <p className="mt-2 rounded bg-[var(--ros-danger)]/10 px-2.5 py-1.5 text-xs font-semibold text-[var(--ros-danger)]">
                              ⚠ {tr("Allergies / Régime :", "Allergies / Diet:")}{" "}
                              {selectedTableReservation.dietaryNotes}
                            </p>
                          ) : null}

                          {selectedTableReservation.preorderSummary ? (
                            <p className="mt-2 rounded bg-[var(--ros-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--ros-ink)]">
                              🍽 {tr("Pré-commande :", "Pre-order:")}{" "}
                              {selectedTableReservation.preorderSummary}
                            </p>
                          ) : null}

                          {selectedTableReservation.eventTicketCode ? (
                            <p className="mt-2 text-xs font-semibold text-[var(--ros-brand-primary)]">
                              🎟 {selectedTableReservation.eventTicketCode} ·{" "}
                              {selectedTableReservation.eventTitle}
                            </p>
                          ) : null}
                        </div>

                        {snapshot.permissions.canSeatAndCheckIn ? (
                          <div className="flex flex-wrap gap-2">
                            {selectedTableReservation.state === "confirmed" ? (
                              <ActionButton
                                variant="secondary"
                                className="flex-1"
                                disabled={busy}
                                onClick={() =>
                                  void handleReservationAction(
                                    selectedTableReservation.id,
                                    selectedTableReservation.version,
                                    "check-in",
                                  )
                                }
                              >
                                {tr("Arrivée", "Check in")}
                              </ActionButton>
                            ) : null}
                            {selectedTableReservation.state === "confirmed" ||
                            selectedTableReservation.state === "checked_in" ? (
                              <ActionButton
                                variant="primary"
                                className="flex-1"
                                disabled={busy}
                                onClick={() =>
                                  void handleReservationAction(
                                    selectedTableReservation.id,
                                    selectedTableReservation.version,
                                    "seat",
                                  )
                                }
                              >
                                {tr("Installer à table", "Seat now")}
                              </ActionButton>
                            ) : null}
                            {selectedTableReservation.state === "seated" ? (
                              <div className="flex w-full flex-col gap-2">
                                <FieldInput
                                  id="live-pos-bill-xof"
                                  type="number"
                                  min={0}
                                  step={500}
                                  label={tr(
                                    "Addition encaissée FCFA (optionnel — enrichit le ticket moyen CRM)",
                                    "Final bill XOF (optional — updates CRM avg ticket)",
                                  )}
                                  placeholder="Ex. 45000"
                                  value={closeBillXof}
                                  onChange={(e) => setCloseBillXof(e.target.value)}
                                />
                                {Number(closeBillXof) > 0 ? (
                                  <ActionButton
                                    variant="primary"
                                    disabled={busy}
                                    onClick={() =>
                                      void handleCloseBillAndReleaseTable(
                                        selectedTableReservation.id,
                                      )
                                    }
                                  >
                                    {tr(
                                      "Encaisser dans le CRM & Libérer la table ✓",
                                      "Record bill in CRM & Release table ✓",
                                    )}
                                  </ActionButton>
                                ) : (
                                  <ActionButton
                                    variant="primary"
                                    disabled={busy}
                                    onClick={() =>
                                      void handleReservationAction(
                                        selectedTableReservation.id,
                                        selectedTableReservation.version,
                                        "complete",
                                      )
                                    }
                                  >
                                    {tr("Libérer la table ✓", "Release table ✓")}
                                  </ActionButton>
                                )}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </Card>
                ) : null}

                {/* File des prochaines arrivées (Glisser-Déposer ou Placement tactile 1-Tap sur le plan 2D) */}
                <Card className="p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-[var(--ros-ink)]">
                      {tr("Prochaines arrivées", "Upcoming arrivals")} ({upcomingList.length})
                    </h3>
                    {snapshot.permissions.canSeatAndCheckIn && upcomingList.length > 0 ? (
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-[var(--ros-text-muted)]">
                        <input
                          type="checkbox"
                          checked={seatOnDrop}
                          onChange={(e) => setSeatOnDrop(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[#FF8604]"
                        />
                        <span>
                          {tr("Installer au dépôt", "Seat on drop")}
                        </span>
                      </label>
                    ) : null}
                  </div>
                  {snapshot.permissions.canSeatAndCheckIn && upcomingList.length > 0 ? (
                    <p className="mt-1 text-[11px] text-[var(--ros-text-muted)]">
                      {tr(
                        "Glissez une carte vers une table du Plan 2D (ou touchez « ⇥ Placer » sur tablette).",
                        "Drag a card onto any table on the 2D Map (or tap '⇥ Place' on tablet).",
                      )}
                    </p>
                  ) : null}
                  {upcomingList.length === 0 ? (
                    <p className="mt-2 text-xs text-[var(--ros-text-muted)]">
                      {tr(
                        "Aucune arrivée en attente pour le moment.",
                        "No pending arrivals right now.",
                      )}
                    </p>
                  ) : (
                    <div className="mt-3 flex max-h-[420px] flex-col gap-2.5 overflow-y-auto pr-1">
                      {upcomingList.map((res) => {
                        const isPlacingThis = placingReservationId === res.id;
                        const canDrag = snapshot.permissions.canSeatAndCheckIn && !busy;
                        return (
                          <div
                            key={res.id}
                            draggable={canDrag}
                            onDragStart={(ev) => {
                              ev.dataTransfer.effectAllowed = "move";
                              ev.dataTransfer.setData(
                                "application/x-ros-reservation-id",
                                res.id,
                              );
                              ev.dataTransfer.setData("text/plain", res.id);
                              setDraggingReservationId(res.id);
                            }}
                            onDragEnd={() => {
                              setDraggingReservationId(null);
                              setGridDragOverTableId(null);
                            }}
                            className={`rounded-[var(--ros-radius-control)] border bg-[var(--ros-bg)] p-3 transition ${
                              isPlacingThis
                                ? "border-[#FF8604] ring-2 ring-[#FF8604]/40"
                                : "border-[var(--ros-border)]"
                            } ${canDrag ? "cursor-grab active:cursor-grabbing" : ""}`}
                          >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="text-sm font-bold text-[var(--ros-ink)]">
                                {formatShortTime(
                                  res.startsAt,
                                  snapshot.restaurant.timezone,
                                  locale,
                                )}{" "}
                                · {res.guestName} ({res.partySize}p)
                              </p>
                              <p className="text-[11px] text-[var(--ros-text-muted)]">
                                {res.publicReference}
                                {res.tableLabels.length > 0
                                  ? ` · ${res.tableLabels.join(", ")}`
                                  : ` · ${tr("Sans table", "Unassigned")}`}
                              </p>
                            </div>
                            <StatusBadge
                              variant={
                                res.state === "checked_in" ? "success" : "pending"
                              }
                            >
                              {res.state === "checked_in"
                                ? tr("Arrivé", "Here")
                                : res.state === "pending"
                                  ? tr("À confirmer", "Pending")
                                  : tr("Attendu", "Confirmed")}
                            </StatusBadge>
                          </div>

                          {/* Alertes rapides */}
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {res.crmTags.map((tag) => (
                              <NeutralBadge key={tag}>{tag.toUpperCase()}</NeutralBadge>
                            ))}
                            {res.depositState === "paid" ? (
                              <StatusBadge variant="success">
                                {tr("Acompte payé", "Deposit paid")}
                              </StatusBadge>
                            ) : res.depositState === "pending" ? (
                              <StatusBadge variant="pending">
                                {tr("Acompte dû", "Deposit due")}
                              </StatusBadge>
                            ) : null}
                            {res.preorderItemsCount > 0 ? (
                              <NeutralBadge>
                                🍽 {res.preorderItemsCount} {tr("plats", "dishes")}
                              </NeutralBadge>
                            ) : null}
                            {res.eventTicketCode ? (
                              <NeutralBadge>🎟 {res.eventTicketCode}</NeutralBadge>
                            ) : null}
                          </div>

                          {res.dietaryNotes ? (
                            <p className="mt-1.5 text-[11px] font-semibold text-[var(--ros-danger)]">
                              ⚠ {res.dietaryNotes}
                            </p>
                          ) : null}

                          {snapshot.permissions.canSeatAndCheckIn ? (
                            <div className="mt-2.5 flex flex-wrap gap-1.5">
                              {res.state === "pending" ? (
                                <ActionButton
                                  variant="secondary"
                                  className="min-h-[30px] px-2.5 py-1 text-xs"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleReservationAction(res.id, res.version, "confirm")
                                  }
                                >
                                  {tr("Confirmer", "Confirm")}
                                </ActionButton>
                              ) : null}
                              {res.state === "confirmed" ? (
                                <ActionButton
                                  variant="secondary"
                                  className="min-h-[30px] px-2.5 py-1 text-xs"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleReservationAction(res.id, res.version, "check-in")
                                  }
                                >
                                  {tr("Arrivée", "Check in")}
                                </ActionButton>
                              ) : null}
                              {(res.state === "confirmed" || res.state === "checked_in") &&
                              res.tableIds.length > 0 ? (
                                <ActionButton
                                  variant="primary"
                                  className="min-h-[30px] px-2.5 py-1 text-xs"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleReservationAction(res.id, res.version, "seat")
                                  }
                                >
                                  {tr("Installer", "Seat")}
                                </ActionButton>
                              ) : null}
                              <ActionButton
                                variant="secondary"
                                className="min-h-[30px] px-2.5 py-1 text-xs"
                                disabled={busy}
                                onClick={() =>
                                  setPlacingReservationId((prev) =>
                                    prev === res.id ? null : res.id,
                                  )
                                }
                              >
                                {isPlacingThis
                                  ? tr("✕ Annuler placement", "✕ Cancel place")
                                  : tr("⇥ Placer sur plan", "⇥ Place on map")}
                              </ActionButton>
                              {selectedTable &&
                              selectedTable.liveStatus === "free" &&
                              (res.state === "confirmed" || res.state === "checked_in") ? (
                                <ActionButton
                                  variant="secondary"
                                  className="min-h-[30px] px-2.5 py-1 text-xs"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleAssignAndSeatOnSelectedTable(res.id, res.version)
                                  }
                                >
                                  {tr(
                                    `Affecter à ${selectedTable.label}`,
                                    `Assign to ${selectedTable.label}`,
                                  )}
                                </ActionButton>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      );
                      })}
                    </div>
                  )}
                </Card>

                {/* Tables actuellement en cours de repas */}
                {seatedList.length > 0 ? (
                  <Card className="p-4">
                    <h3 className="text-sm font-bold text-[var(--ros-ink)]">
                      {tr("En salle actuellement", "Currently dining")} ({seatedList.length})
                    </h3>
                    <div className="mt-2.5 flex flex-col gap-2">
                      {seatedList.map((res) => (
                        <div
                          key={res.id}
                          className="flex items-center justify-between gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-2"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-xs font-bold text-[var(--ros-ink)]">
                              {res.tableLabels.join(", ") || "Table"} · {res.guestName} (
                              {res.partySize}p)
                            </p>
                            {res.preorderSummary ? (
                              <p className="truncate text-[11px] text-[var(--ros-text-muted)]">
                                🍽 {res.preorderSummary}
                              </p>
                            ) : null}
                          </div>
                          {snapshot.permissions.canSeatAndCheckIn ? (
                            <ActionButton
                              variant="secondary"
                              className="min-h-[28px] shrink-0 px-2.5 py-1 text-xs"
                              disabled={busy}
                              onClick={() =>
                                void handleReservationAction(res.id, res.version, "complete")
                              }
                            >
                              {tr("Libérer", "Release")}
                            </ActionButton>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </Card>
                ) : null}
              </div>
            </div>
          </>
        )}
      </div>
    </AppShellL02>
  );
}
