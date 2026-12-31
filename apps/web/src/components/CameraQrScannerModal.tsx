"use client";

import { useI18n } from "@/lib/i18n";
import { ActionButton, AlertBanner } from "@ros/ui";
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";

interface DetectedBarcode {
  rawValue?: string;
}

interface NativeBarcodeDetector {
  detect(source: ImageBitmapSource): Promise<DetectedBarcode[]>;
}

type BarcodeDetectorConstructor = new (options?: {
  formats?: string[];
}) => NativeBarcodeDetector;

/**
 * Extrait un code d'entrée DJI' (`ROS-…`, `EVT-…`, `PASS-…`) depuis n'importe quel payload QR
 * (lien privé `/reservations/ROS-XXXX#token=...`, URL à paramètre ou code brut).
 */
export function extractCheckInCodeFromQrPayload(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const directMatch = /\b((?:ROS|EVT|PASS)-[A-Z0-9]{4,24})\b/i.exec(trimmed);
  if (directMatch?.[1]) {
    return directMatch[1].toUpperCase();
  }

  try {
    const parsed = new URL(trimmed);
    const paramCode =
      parsed.searchParams.get("code") ??
      parsed.searchParams.get("ticket") ??
      parsed.searchParams.get("pass") ??
      parsed.searchParams.get("ref");
    if (paramCode && /^[A-Z0-9-]{4,32}$/i.test(paramCode.trim())) {
      return paramCode.trim().toUpperCase();
    }
  } catch {
    // Non-URL
  }

  const cleanRaw = trimmed.toUpperCase();
  if (/^[A-Z0-9-]{4,32}$/.test(cleanRaw)) {
    return cleanRaw;
  }

  return null;
}

export interface CameraQrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onCodeDetected: (code: string) => void;
}

/**
 * Lecteur QR Code caméra temps réel sans dépendance externe (0 CDN, 100 % CSP & 4G) :
 * - Ouvre la caméra arrière (`facingMode: "environment"`) avec viseur Obsidian & Ambre.
 * - Détecte les QR Codes en continu via l'API native `BarcodeDetector` (Chrome Android, Safari iOS 17.2+, Edge, Desktop).
 * - Propose aussi la lecture depuis une photo caméra système (`capture="environment"`) en secours universel.
 */
export function CameraQrScannerModal({
  open,
  onClose,
  onCodeDetected,
}: CameraQrScannerModalProps) {
  const { tr } = useI18n();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lockedRef = useRef(false);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [detectorSupported, setDetectorSupported] = useState(true);
  const [manualFallback, setManualFallback] = useState("");

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const deliverCode = useCallback(
    (rawPayload: string) => {
      if (lockedRef.current) return;
      const extracted = extractCheckInCodeFromQrPayload(rawPayload);
      if (!extracted) return;
      lockedRef.current = true;
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        navigator.vibrate(40);
      }
      stopCamera();
      onCodeDetected(extracted);
    },
    [onCodeDetected, stopCamera],
  );

  useEffect(() => {
    if (!open) {
      stopCamera();
      lockedRef.current = false;
      return undefined;
    }

    lockedRef.current = false;
    setCameraError(null);

    const DetectorCtor = (
      typeof window !== "undefined"
        ? (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor })
            .BarcodeDetector
        : undefined
    );
    const hasNativeDetector = typeof DetectorCtor === "function";
    setDetectorSupported(hasNativeDetector);

    let cancelled = false;
    let scanTimer = 0;

    async function startStream() {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== "function"
      ) {
        setCameraError(
          tr(
            "Caméra non accessible sur cet appareil. Utilisez la prise de photo ou saisissez le code ci-dessous.",
            "Camera unavailable on this device. Use photo capture or type the code below.",
          ),
        );
        return;
      }

      try {
        const mediaStream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        if (cancelled) {
          for (const t of mediaStream.getTracks()) t.stop();
          return;
        }

        streamRef.current = mediaStream;
        if (videoRef.current) {
          videoRef.current.srcObject = mediaStream;
          await videoRef.current.play().catch(() => undefined);
        }

        if (hasNativeDetector && DetectorCtor) {
          const detector = new DetectorCtor({ formats: ["qr_code"] });
          scanTimer = window.setInterval(async () => {
            if (
              cancelled ||
              lockedRef.current ||
              !videoRef.current ||
              videoRef.current.readyState < 2
            ) {
              return;
            }
            try {
              const codes = await detector.detect(videoRef.current);
              for (const item of codes) {
                if (item.rawValue) {
                  deliverCode(item.rawValue);
                  break;
                }
              }
            } catch {
              // Frame non décodable — continuer
            }
          }, 220);
        }
      } catch {
        if (!cancelled) {
          setCameraError(
            tr(
              "Autorisez l'accès à la caméra du navigateur pour scanner les billets QR en direct.",
              "Allow browser camera access to scan guest QR tickets live.",
            ),
          );
        }
      }
    }

    void startStream();

    return () => {
      cancelled = true;
      if (scanTimer) window.clearInterval(scanTimer);
      stopCamera();
    };
  }, [open, deliverCode, stopCamera, tr]);

  async function handlePhotoCaptureFallback(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const DetectorCtor = (
      window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }
    ).BarcodeDetector;
    if (!DetectorCtor || typeof createImageBitmap !== "function") {
      setCameraError(
        tr(
          "Décodage photo non pris en charge sur ce navigateur : saisissez les caractères du billet.",
          "Photo QR decoding unsupported in this browser: enter the ticket code below.",
        ),
      );
      return;
    }
    try {
      const bitmap = await createImageBitmap(file);
      const detector = new DetectorCtor({ formats: ["qr_code"] });
      const codes = await detector.detect(bitmap);
      const first = codes.find((c) => Boolean(c.rawValue))?.rawValue;
      if (first) {
        deliverCode(first);
      } else {
        setCameraError(
          tr(
            "Aucun QR Code lisible détecté sur cette image. Rapprochez le billet.",
            "No readable QR Code found in this image. Move closer to the ticket.",
          ),
        );
      }
    } catch {
      setCameraError(
        tr("Impossible d'analyser cette image.", "Unable to decode this image."),
      );
    }
  }

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={tr("Scanner un QR Code client", "Scan guest QR Code")}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-md overflow-hidden rounded-[var(--ros-radius-card)] border border-white/15 bg-[#0F0F10] text-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div>
            <p className="text-[11px] font-bold tracking-wider text-[#FFA33A] uppercase">
              {tr("Accueil & Entrée", "Door & Hostess Check-in")}
            </p>
            <h2 className="text-base font-bold text-white">
              {tr("Scanner un Billet ou QR Réservation", "Scan Ticket or Booking QR")}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-semibold text-white hover:bg-white/20"
          >
            {tr("Fermer", "Close")}
          </button>
        </div>

        <div className="space-y-4 p-5">
          {/* Viseur caméra */}
          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-xl border border-white/15 bg-black">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className="h-full w-full object-cover"
            />
            {/* Coins de visée Ambre DJI' */}
            <div className="pointer-events-none absolute inset-8 rounded-xl border-2 border-[#FF8604]/80 shadow-[0_0_0_999px_rgba(0,0,0,0.32)]" />
            <div className="pointer-events-none absolute inset-x-0 bottom-2.5 text-center text-[11px] font-semibold text-white/85">
              {tr(
                "Placez le QR Code ROS-… / EVT-… / PASS-… dans le cadre",
                "Align the ROS-… / EVT-… / PASS-… QR Code inside the frame",
              )}
            </div>
          </div>

          {cameraError ? <AlertBanner variant="danger">{cameraError}</AlertBanner> : null}

          {!detectorSupported ? (
            <AlertBanner variant="pending">
              {tr(
                "Lecture vidéo directe limitée sur ce navigateur : collez ou saisissez le code ci-dessous.",
                "Live video QR decoding is limited in this browser: paste or type the code below.",
              )}
            </AlertBanner>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-[var(--ros-radius-control)] border border-white/15 bg-white/[0.08] px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/15">
              <span>{tr("📷 Prendre photo QR", "📷 Capture QR photo")}</span>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => void handlePhotoCaptureFallback(e)}
                className="hidden"
              />
            </label>

            <div className="flex flex-1 items-center gap-1.5">
              <input
                type="text"
                value={manualFallback}
                onChange={(e) => setManualFallback(e.target.value.toUpperCase())}
                placeholder="ROS-… / EVT-…"
                className="min-w-0 flex-1 rounded-[var(--ros-radius-control)] border border-white/15 bg-white/[0.07] px-3 py-2 text-xs font-bold text-white placeholder:text-white/40 focus:border-[#FFA33A] focus:outline-none"
              />
              <ActionButton
                variant="accent"
                disabled={!manualFallback.trim()}
                onClick={() => deliverCode(manualFallback)}
              >
                OK
              </ActionButton>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
