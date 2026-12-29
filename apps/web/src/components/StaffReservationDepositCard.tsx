"use client";

import { formatDepositXof } from "@/components/GuestDepositPaymentCard";
import { useI18n } from "@/lib/i18n";
import type { ReservationDepositSummaryDto } from "@ros/contracts";
import { ActionButton, AlertBanner, Card, NeutralBadge, StatusBadge } from "@ros/ui";
import { useCallback, useEffect, useState } from "react";

export interface StaffReservationDepositCardProps {
  restaurantId: string;
  reservationId: string;
  canManage: boolean;
  onReservationChanged: () => Promise<void> | void;
}

export function StaffReservationDepositCard({
  restaurantId,
  reservationId,
  canManage,
  onReservationChanged,
}: StaffReservationDepositCardProps) {
  const { tr } = useI18n();
  const [deposit, setDeposit] = useState<ReservationDepositSummaryDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/reservations/${reservationId}/deposit`,
        { credentials: "include" },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { deposit?: ReservationDepositSummaryDto | null };
      };
      if (res.ok) {
        setDeposit(json.data?.deposit ?? null);
      }
    } catch {
      // Ignore transient load error
    }
  }, [restaurantId, reservationId]);

  useEffect(() => {
    setDeposit(null);
    void load();
  }, [load]);

  if (!deposit) return null;

  async function runAction(
    action: "mark_paid" | "capture_hold" | "release_hold" | "waive" | "mark_refunded",
  ) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/reservations/${reservationId}/deposit`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { deposit?: ReservationDepositSummaryDto };
        error?: { message?: string };
      };
      if (!res.ok || !json.data?.deposit) {
        setError(
          json.error?.message ??
            tr("Action sur l'acompte impossible.", "Unable to update deposit."),
        );
        return;
      }
      setDeposit(json.data.deposit);
      await onReservationChanged();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-bold tracking-wider text-[var(--ros-brand-primary)] uppercase">
            {tr("Acompte anti no-show", "Anti no-show deposit")}
          </p>
          <p className="mt-0.5 text-base font-extrabold text-[var(--ros-ink)]">
            {formatDepositXof(deposit.amountXof)}{" "}
            <span className="font-mono text-xs font-normal text-[var(--ros-text-muted)]">
              ({deposit.depositReference} · {deposit.paymentMethod.toUpperCase()})
            </span>
          </p>
        </div>

        {deposit.state === "paid" ? (
          <StatusBadge variant="success">{tr("Payé", "Paid")}</StatusBadge>
        ) : deposit.state === "authorized_hold" ? (
          <StatusBadge variant="success">
            {tr("Empreinte CB (0 débité)", "Card hold (0 charged)")}
          </StatusBadge>
        ) : deposit.state === "waived" ? (
          <StatusBadge variant="success">{tr("Exonéré (VIP)", "Waived (VIP)")}</StatusBadge>
        ) : deposit.state === "refunded" ? (
          <NeutralBadge>{tr("Remboursé", "Refunded")}</NeutralBadge>
        ) : (
          <StatusBadge variant="pending">{tr("En attente", "Pending")}</StatusBadge>
        )}
      </div>

      {error ? (
        <div className="mt-3">
          <AlertBanner variant="danger">{error}</AlertBanner>
        </div>
      ) : null}

      {canManage ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {deposit.state === "pending" || deposit.state === "failed" ? (
            <>
              <ActionButton
                variant="primary"
                disabled={busy}
                onClick={() => void runAction("mark_paid")}
              >
                {tr("Marquer payé (confirmer)", "Mark paid (confirm)")}
              </ActionButton>
              <ActionButton
                variant="secondary"
                disabled={busy}
                onClick={() => void runAction("waive")}
              >
                {tr("Exonérer VIP", "Waive VIP")}
              </ActionButton>
            </>
          ) : null}
          {deposit.state === "authorized_hold" ? (
            <>
              <ActionButton
                variant="danger"
                disabled={busy}
                onClick={() => void runAction("capture_hold")}
              >
                {tr("Capturer l'empreinte CB (No-Show)", "Capture card hold (No-Show)")}
              </ActionButton>
              <ActionButton
                variant="secondary"
                disabled={busy}
                onClick={() => void runAction("release_hold")}
              >
                {tr("Libérer l'empreinte CB", "Release card hold")}
              </ActionButton>
            </>
          ) : null}
          {deposit.state === "paid" ? (
            <ActionButton
              variant="secondary"
              disabled={busy}
              onClick={() => void runAction("mark_refunded")}
            >
              {tr("Marquer remboursé", "Mark refunded")}
            </ActionButton>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
