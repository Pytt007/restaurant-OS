"use client";

import { useEffect } from "react";

/**
 * Révélation progressive au scroll pour le site vitrine (`/`) via IntersectionObserver natif.
 * Garanties d'accessibilité & robustesse :
 * - Par défaut (SSR, JS désactivé, erreur JS ou `prefers-reduced-motion: reduce`),
 *   tous les blocs `[data-ros-reveal]` restent à `opacity: 1; transform: none`.
 * - Seuls les éléments situés sous la ligne de flottaison au chargement reçoivent
 *   la classe de préparation `.ros-reveal-pending`, puis basculent définitivement en
 *   `data-revealed="true"` dès qu'ils entrent dans le viewport (ou via filet de sécurité).
 */
export function LandingScrollReveal() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || typeof IntersectionObserver === "undefined") return;

    const nodes = Array.from(document.querySelectorAll<HTMLElement>("[data-ros-reveal]"));
    if (nodes.length === 0) return;

    const viewportH = window.innerHeight || 900;
    const pending: HTMLElement[] = [];

    for (const el of nodes) {
      const rect = el.getBoundingClientRect();
      if (rect.top <= viewportH * 0.94) {
        el.dataset.revealed = "true";
      } else {
        el.classList.add("ros-reveal-pending");
        pending.push(el);
      }
    }

    if (pending.length === 0) return;

    const revealEl = (el: HTMLElement) => {
      el.dataset.revealed = "true";
      el.classList.remove("ros-reveal-pending");
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const target = entry.target as HTMLElement;
            revealEl(target);
            observer.unobserve(target);
          }
        }
      },
      { threshold: 0.1, rootMargin: "0px 0px -32px 0px" },
    );

    for (const el of pending) {
      observer.observe(el);
    }

    return () => {
      observer.disconnect();
      for (const el of pending) {
        revealEl(el);
      }
    };
  }, []);

  return null;
}
