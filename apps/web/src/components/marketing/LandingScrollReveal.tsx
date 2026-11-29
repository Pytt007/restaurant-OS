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

    const pendingSet = new Set(pending);
    const revealEl = (el: HTMLElement) => {
      el.dataset.revealed = "true";
      el.classList.remove("ros-reveal-pending");
      pendingSet.delete(el);
    };

    const revealInViewport = () => {
      const currentH = window.innerHeight || 900;
      for (const el of Array.from(pendingSet)) {
        const rect = el.getBoundingClientRect();
        if (rect.top <= currentH * 1.05 && rect.bottom >= -40) {
          revealEl(el);
          observer.unobserve(el);
        }
      }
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
      { threshold: 0.01, rootMargin: "0px 0px -12px 0px" },
    );

    for (const el of pending) {
      observer.observe(el);
    }

    // Filets de sécurité : révélation au scroll/resize et délai maximal garantissant zéro bloc bloqué invisible
    window.addEventListener("scroll", revealInViewport, { passive: true });
    window.addEventListener("resize", revealInViewport, { passive: true });
    const failSafeTimer = window.setTimeout(() => {
      for (const el of Array.from(pendingSet)) {
        revealEl(el);
        observer.unobserve(el);
      }
    }, 2500);

    return () => {
      window.clearTimeout(failSafeTimer);
      window.removeEventListener("scroll", revealInViewport);
      window.removeEventListener("resize", revealInViewport);
      observer.disconnect();
      for (const el of pending) {
        revealEl(el);
      }
    };
  }, []);

  return null;
}
