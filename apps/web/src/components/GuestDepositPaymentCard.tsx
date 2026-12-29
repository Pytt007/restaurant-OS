"use client";

import { useI18n } from "@/lib/i18n";
import type {
  DepositPaymentMethodDto,
  ReservationDepositSummaryDto,
} from "@ros/contracts";
import { ActionButton, AlertBanner, NeutralBadge, StatusBadge } from "@ros/ui";
import { useState } from "react";

const MOBILE_MONEY_METHODS: Array<{
  code: DepositPaymentMethodDto;
  label: string;
}> = [
  { code: "wave", label: "Wave" },
  { code: "orange", label: "Orange Money" },
  { code: "mtn", label: "MTN MoMo" },
  { code: "moov", label: "Moov Money" },
  { code: "djamo", label: "Djamo" },
  { code: "card", label: "Carte Visa / Mastercard (Empreinte CB)" },
];

export function formatDepositXof(amount: number): string {
  return `${String(Math.round(amount)).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} FCFA`;
}

export interface GuestDepositPaymentCardProps {
  reservationReference: string;
  deposit: ReservationDepositSummaryDto;
  getPrivateToken: () => string | null;
  simulatorAvailable?: boolean | undefined;
  openInNewTab?: boolean | undefined;
  onPaid?:
    | ((next: {
        deposit: ReservationDepositSummaryDto;
        reservationState: "confirmed" | "pending";
      }) => void)
    | undefined;
}

export function GuestDepositPaymentCard({
  reservationReference,
  deposit,
  getPrivateToken,
  simulatorAvailable = false,
  openInNewTab = false,
  onPaid,
}: GuestDepositPaymentCardProps) {
  const { tr } = useI18n();
  const [method, setMethod] = useState<DepositPaymentMethodDto>(deposit.paymentMethod || "wave");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isPaid = deposit.state === "paid";
  const isHold = deposit.state === "authorized_hold";
  const isWaived = deposit.state === "waived";
  const isRefunded = deposit.state === "refunded";
  const needsPayment = deposit.state === "pending" || deposit.state === "failed";

  async function launchCheckout(simulateInstantPay: boolean) {
    const rawToken = getPrivateToken();
    if (!rawToken) {
      setError(
        tr(
          "Jeton privé manquant : ouvrez votre lien privé de réservation pour régler l'acompte.",
          "Missing private token: open your private booking link to settle the deposit.",
        ),
      );
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v1/public/reservations/${encodeURIComponent(reservationReference)}/deposit/checkout`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-reservation-token": rawToken,
          },
          body: JSON.stringify({
            paymentMethod: method,
            ...(simulateInstantPay ? { simulateInstantPay: true } : {}),
          }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: {
          deposit: ReservationDepositSummaryDto;
          checkoutUrl: string | null;
          reservationState: "confirmed" | "pending";
          simulatedPaid: boolean;
        };
        error?: { message?: string };
      };

      if (!res.ok || !json.data) {
        setError(
          json.error?.message ??
            tr(
              "Impossible d'initialiser le paiement Mobile Money.",
              "Unable to start Mobile Money payment.",
            ),
        );
        return;
      }

      if (
        json.data.simulatedPaid ||
        json.data.deposit.state === "paid" ||
        json.data.deposit.state === "authorized_hold"
      ) {
        onPaid?.({
          deposit: json.data.deposit,
          reservationState: json.data.reservationState,
        });
        return;
      }

      if (json.data.checkoutUrl && typeof window !== "undefined") {
        if (openInNewTab) {
          window.open(json.data.checkoutUrl, "_blank", "noopener,noreferrer");
        } else {
          window.location.assign(json.data.checkoutUrl);
        }
      }
    } catch {
      setError(
        tr(
          "Erreur réseau lors de la connexion au service Mobile Money.",
          "Network error while connecting to Mobile Money checkout.",
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-5 rounded-[var(--ros-radius-panel)] border border-[var(--ros-brand-accent)]/45 bg-[var(--ros-brand-cream)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-bold tracking-wider text-[var(--ros-brand-primary)] uppercase">
            {tr("Garantie anti no-show Mobile Money", "Mobile Money booking deposit")}
          </p>
          <p className="mt-0.5 text-lg font-extrabold text-[var(--ros-ink)]">
            {formatDepositXof(deposit.amountXof)}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono text-xs text-[var(--ros-text-muted)]">
            {deposit.depositReference}
          </span>
          {isPaid ? (
            <StatusBadge variant="success">
              {tr("✓ Acompte réglé", "✓ Deposit paid")}
            </StatusBadge>
          ) : isHold ? (
            <StatusBadge variant="success">
              {tr("✓ Empreinte CB active (0 débité)", "✓ Card hold active (0 charged)")}
            </StatusBadge>
          ) : isWaived ? (
            <StatusBadge variant="success">
              {tr("Exonéré", "Waived")}
            </StatusBadge>
          ) : isRefunded ? (
            <NeutralBadge>{tr("Remboursé", "Refunded")}</NeutralBadge>
          ) : (
            <StatusBadge variant="pending">
              {tr("À régler pour confirmer", "Payment required")}
            </StatusBadge>
          )}
        </div>
      </div>

      {isPaid ? (
        <p className="mt-2 text-xs text-[var(--ros-ink)]">
          {tr(
            `Votre acompte (${deposit.paymentMethod.toUpperCase()}) a bien été reçu et votre table est garantie.`,
            `Your deposit (${deposit.paymentMethod.toUpperCase()}) has been received and your table is guaranteed.`,
          )}
        </p>
      ) : isHold ? (
        <p className="mt-2 text-xs text-[var(--ros-ink)]">
          {tr(
            "Votre empreinte Carte Bancaire (0 FCFA débité aujourd'hui) est enregistrée et votre réservation est confirmée. Aucun prélèvement n'a lieu si vous honorez votre réservation.",
            "Your bank card hold (0 XOF charged today) is active and your booking is confirmed. Nothing is charged when you attend.",
          )}
        </p>
      ) : needsPayment ? (
        <div className="mt-3 space-y-3 print:hidden">
          <p className="text-xs leading-relaxed text-[var(--ros-text-muted)]">
            {tr(
              "Choisissez votre opérateur Mobile Money pour valider instantanément votre table :",
              "Select your Mobile Money provider to confirm your table instantly:",
            )}
          </p>

          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Mobile Money">
            {MOBILE_MONEY_METHODS.map((m) => {
              const active = method === m.code;
              return (
                <button
                  key={m.code}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setMethod(m.code)}
                  className={
                    active
                      ? "cursor-pointer rounded-full border border-[var(--ros-brand-primary)] bg-[#181818] px-3 py-1.5 text-xs font-bold text-[#FFA33A]"
                      : "cursor-pointer rounded-full border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--ros-ink)] hover:border-[var(--ros-brand-primary)]"
                  }
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}

          <div className="flex flex-wrap gap-2">
            <ActionButton
              type="button"
              variant="primary"
              disabled={busy}
              onClick={() => void launchCheckout(false)}
            >
              {busy
                ? tr("Ouverture Jèko...", "Opening Jèko...")
                : tr(
                    `Payer ${formatDepositXof(deposit.amountXof)} via ${
                      MOBILE_MONEY_METHODS.find((x) => x.code === method)?.label ?? "Mobile Money"
                    } →`,
                    `Pay ${formatDepositXof(deposit.amountXof)} with ${
                      MOBILE_MONEY_METHODS.find((x) => x.code === method)?.label ?? "Mobile Money"
                    } →`,
                  )}
            </ActionButton>

            {simulatorAvailable ? (
              <ActionButton
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => void launchCheckout(true)}
              >
                {tr(
                  "Simuler paiement validé (local)",
                  "Simulate verified payment (local)",
                )}
              </ActionButton>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
