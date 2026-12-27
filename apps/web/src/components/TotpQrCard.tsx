"use client";

import { ActionButton, LoadingSkeleton } from "@ros/ui";
import QRCode from "qrcode";
import { useEffect, useMemo, useState } from "react";

export interface TotpQrCardProps {
  totpURI: string;
  backupCodes: readonly string[];
}

function extractTotpSecret(totpURI: string): string | null {
  try {
    const parsed = new URL(totpURI);
    return parsed.searchParams.get("secret")?.trim() || null;
  } catch {
    const match = /[?&]secret=([^&]+)/i.exec(totpURI);
    return match?.[1]?.trim() ?? null;
  }
}

/**
 * Affiche un QR Code 2FA TOTP généré 100 % localement dans le navigateur (zéro appel réseau externe),
 * avec copie en 1 clic de la clé manuelle et des codes de secours.
 */
export function TotpQrCard({ totpURI, backupCodes }: TotpQrCardProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<"secret" | "codes" | null>(null);

  const manualSecret = useMemo(() => extractTotpSecret(totpURI), [totpURI]);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(totpURI, {
      width: 204,
      margin: 2,
      errorCorrectionLevel: "M",
      color: {
        dark: "#111111",
        light: "#FFFFFF",
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [totpURI]);

  async function copyText(text: string, target: "secret" | "codes") {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      window.setTimeout(() => {
        setCopiedTarget((curr) => (curr === target ? null : curr));
      }, 2000);
    } catch {
      // Clipboard indisponible : l'utilisateur peut sélectionner manuellement
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col items-center gap-4 rounded-[var(--ros-radius-panel)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4 sm:flex-row sm:items-start">
        <div className="flex h-[184px] w-[184px] shrink-0 items-center justify-center rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-white p-2 shadow-xs">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt="QR Code de configuration 2FA TOTP Restaurant OS"
              width={168}
              height={168}
              className="h-[168px] w-[168px] rounded-[6px]"
            />
          ) : (
            <LoadingSkeleton className="h-[168px] w-[168px]" />
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2.5">
          <div>
            <p className="text-sm font-semibold text-[var(--ros-ink)]">
              Scannez ce QR Code avec votre application d&apos;authentification
            </p>
            <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
              Compatible Google Authenticator, Authy, 1Password ou Microsoft Authenticator.
            </p>
          </div>

          {manualSecret ? (
            <div className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[var(--ros-text-muted)] uppercase">
                  Clé manuelle (si vous ne pouvez pas scanner)
                </span>
                <ActionButton
                  variant="secondary"
                  className="min-h-[30px] px-2.5 py-1 text-xs"
                  onClick={() => void copyText(manualSecret, "secret")}
                >
                  {copiedTarget === "secret" ? "Copié ✓" : "Copier la clé"}
                </ActionButton>
              </div>
              <code className="mt-1.5 block break-all font-mono text-xs font-semibold tracking-wider text-[var(--ros-ink)]">
                {manualSecret}
              </code>
            </div>
          ) : null}

          <details className="text-xs text-[var(--ros-text-muted)]">
            <summary className="cursor-pointer font-medium hover:text-[var(--ros-ink)]">
              Afficher l&apos;URI TOTP complète
            </summary>
            <code className="mt-1.5 block break-all rounded-[var(--ros-radius-icon)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-2 font-mono text-[11px] text-[var(--ros-ink)]">
              {totpURI}
            </code>
          </details>
        </div>
      </div>

      <div className="rounded-[var(--ros-radius-panel)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold text-[var(--ros-ink)]">
            Codes de secours (usage unique — sauvegardez-les maintenant)
          </p>
          <ActionButton
            variant="secondary"
            className="min-h-[30px] px-2.5 py-1 text-xs"
            onClick={() => void copyText(backupCodes.join("\n"), "codes")}
          >
            {copiedTarget === "codes" ? "Codes copiés ✓" : "Copier les codes"}
          </ActionButton>
        </div>
        <ul className="mt-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {backupCodes.map((code) => (
            <li
              key={code}
              className="rounded-[var(--ros-radius-icon)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-2.5 py-1.5 text-center font-mono text-xs font-semibold text-[var(--ros-ink)]"
            >
              {code}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
