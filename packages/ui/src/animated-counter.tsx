"use client";

import { useEffect, useRef, useState } from "react";

export interface AnimatedCounterProps {
  value: number;
  prefix?: string;
  suffix?: string;
  durationMs?: number;
  formatLocale?: boolean;
  className?: string;
}

/**
 * Compteur statistique fluide sans dépendance externe (rAF + cubic ease-out).
 * - Rendu SSR exact (zéro flash à 0 côté serveur, zéro erreur d'hydratation).
 * - Anime l'entrée initiale (0 -> valeur en ~280ms), puis interpole uniquement si la valeur
 *   change réellement (ex. changement Jour/Semaine), sans jamais rejouer lors d'une actualisation
 *   à valeur identique.
 * - Respecte strictement `prefers-reduced-motion: reduce`.
 */
export function AnimatedCounter({
  value,
  prefix = "",
  suffix = "",
  durationMs = 280,
  formatLocale = false,
  className = "",
}: AnimatedCounterProps) {
  const safeTarget = Number.isFinite(value) ? value : 0;
  const [displayValue, setDisplayValue] = useState<number>(safeTarget);
  const hasMountedRef = useRef(false);
  const prevTargetRef = useRef<number>(safeTarget);
  const currentDisplayRef = useRef<number>(safeTarget);

  useEffect(() => {
    currentDisplayRef.current = displayValue;
  }, [displayValue]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const reducedMotion =
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

    const isInitialMount = !hasMountedRef.current;
    hasMountedRef.current = true;

    if (reducedMotion) {
      prevTargetRef.current = safeTarget;
      currentDisplayRef.current = safeTarget;
      setDisplayValue(safeTarget);
      return undefined;
    }

    // Ne rejoue jamais l'animation lors d'un rafraîchissement si la valeur n'a pas changé
    if (!isInitialMount && safeTarget === prevTargetRef.current) {
      return undefined;
    }

    const fromValue = isInitialMount ? 0 : currentDisplayRef.current;
    const toValue = safeTarget;
    prevTargetRef.current = safeTarget;

    if (fromValue === toValue) {
      setDisplayValue(toValue);
      return undefined;
    }

    const effectiveDuration = isInitialMount
      ? durationMs
      : Math.min(220, durationMs);
    const isIntegerTarget = Number.isInteger(toValue) && Number.isInteger(fromValue);
    let rafId = 0;
    const startTime = performance.now();

    const step = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, Math.max(0, elapsed / effectiveDuration));
      // Courbe naturelle cubic ease-out : 1 - (1 - t)^3
      const eased = 1 - Math.pow(1 - progress, 3);
      const rawCurrent = fromValue + (toValue - fromValue) * eased;
      const nextVal =
        progress >= 1
          ? toValue
          : isIntegerTarget
            ? Math.round(rawCurrent)
            : Number(rawCurrent.toFixed(1));

      currentDisplayRef.current = nextVal;
      setDisplayValue(nextVal);

      if (progress < 1) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [safeTarget, durationMs]);

  const formattedDisplay = formatLocale
    ? displayValue.toLocaleString("fr-FR")
    : String(displayValue);

  return (
    <span
      data-ros-counter={safeTarget}
      className={`tabular-nums ${className}`.trim()}
    >
      {prefix}
      {formattedDisplay}
      {suffix}
    </span>
  );
}
