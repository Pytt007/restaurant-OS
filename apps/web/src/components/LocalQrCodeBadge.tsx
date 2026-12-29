"use client";

import { useI18n } from "@/lib/i18n";
import { ActionButton, LoadingSkeleton } from "@ros/ui";
import QRCode from "qrcode";
import { useEffect, useState } from "react";

export interface LocalQrCodeBadgeProps {
  value: string;
  size?: number;
  downloadFilename?: string;
  caption?: string;
  showDownload?: boolean;
  showCopyLink?: boolean;
}

/**
 * Génère un QR Code 100 % localement dans le navigateur (zéro API tierce, zéro fuite de jeton ou d'URL),
 * avec téléchargement PNG haute définition prêt à imprimer (chevalet de table, billet événement).
 */
export function LocalQrCodeBadge({
  value,
  size = 176,
  downloadFilename = "djidedi-qr.png",
  caption,
  showDownload = true,
  showCopyLink = false,
}: LocalQrCodeBadgeProps) {
  const { tr } = useI18n();
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(value, {
      width: Math.max(size * 2, 360),
      margin: 2,
      errorCorrectionLevel: "M",
      color: {
        dark: "#111111",
        light: "#FFFFFF",
      },
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [value, size]);

  function handleDownloadPng() {
    if (!dataUrl) return;
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = downloadFilename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard non disponible
    }
  }

  return (
    <div className="flex flex-col items-center gap-2.5">
      <div
        className="flex items-center justify-center rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-white p-2.5 shadow-xs"
        style={{ width: size + 20, height: size + 20 }}
      >
        {dataUrl ? (
          <img
            src={dataUrl}
            alt={caption ?? "QR Code DJI'DÈDI"}
            width={size}
            height={size}
            className="rounded-[6px]"
            style={{ width: size, height: size }}
          />
        ) : (
          <div style={{ width: size, height: size }}>
            <LoadingSkeleton className="h-full w-full rounded-[6px]" />
          </div>
        )}
      </div>

      {caption ? (
        <p className="text-center text-xs font-medium text-[var(--ros-text-muted)]">{caption}</p>
      ) : null}

      {showDownload || showCopyLink ? (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {showDownload ? (
            <ActionButton
              variant="secondary"
              className="min-h-[32px] px-3 py-1 text-xs"
              disabled={!dataUrl}
              onClick={handleDownloadPng}
            >
              {tr("Télécharger PNG", "Download PNG")}
            </ActionButton>
          ) : null}
          {showCopyLink ? (
            <ActionButton
              variant="secondary"
              className="min-h-[32px] px-3 py-1 text-xs"
              onClick={() => void handleCopy()}
            >
              {copied ? tr("Copié ✓", "Copied ✓") : tr("Copier le lien", "Copy link")}
            </ActionButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
