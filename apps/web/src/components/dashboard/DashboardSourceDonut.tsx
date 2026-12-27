"use client";

import type { DashboardResponseData } from "@ros/contracts";
import { Card } from "@ros/ui";
import { useEffect, useRef, useState } from "react";

function useAnimatedSvgCount(target: number): number {
  const safeTarget = Number.isFinite(target) ? Math.round(target) : 0;
  const [display, setDisplay] = useState<number>(safeTarget);
  const mountedRef = useRef(false);
  const prevTargetRef = useRef<number>(safeTarget);
  const curDisplayRef = useRef<number>(safeTarget);

  useEffect(() => {
    curDisplayRef.current = display;
  }, [display]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const initial = !mountedRef.current;
    mountedRef.current = true;

    if (reduced) {
      prevTargetRef.current = safeTarget;
      curDisplayRef.current = safeTarget;
      setDisplay(safeTarget);
      return undefined;
    }
    if (!initial && safeTarget === prevTargetRef.current) {
      return undefined;
    }
    const from = initial ? 0 : curDisplayRef.current;
    prevTargetRef.current = safeTarget;
    if (from === safeTarget) {
      setDisplay(safeTarget);
      return undefined;
    }
    let raf = 0;
    const dur = initial ? 280 : 200;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, Math.max(0, (now - start) / dur));
      const eased = 1 - Math.pow(1 - p, 3);
      const val = p >= 1 ? safeTarget : Math.round(from + (safeTarget - from) * eased);
      curDisplayRef.current = val;
      setDisplay(val);
      if (p < 1) raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [safeTarget]);

  return display;
}

export interface DashboardSourceDonutProps {
  sourceBreakdown?: DashboardResponseData["sourceBreakdown"] | undefined;
  kpis: DashboardResponseData["kpis"];
  periodLabel: string;
}

interface DonutSegment {
  readonly label: string;
  readonly count: number;
  readonly color: string;
}

/**
 * Graphique Donut SVG fidèle à la référence dashboard :
 * - Affiche en priorité la répartition réelle par origine (`sourceBreakdown` : Page publique, Widget, Équipe, Import).
 * - Bascule automatiquement sur la répartition réelle par statuts si `sourceBreakdown` est absent.
 */
export function DashboardSourceDonut({
  sourceBreakdown,
  kpis,
  periodLabel,
}: DashboardSourceDonutProps) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const sourceTotal = sourceBreakdown
    ? sourceBreakdown.public +
      sourceBreakdown.widget +
      sourceBreakdown.staff +
      sourceBreakdown.imported
    : 0;

  const useSources = Boolean(sourceBreakdown) && (sourceTotal > 0 || kpis.reservationsTotal === 0);

  const segments: readonly DonutSegment[] = useSources
    ? [
        { label: "Page publique", count: sourceBreakdown?.public ?? 0, color: "#FF8604" },
        { label: "Widget", count: sourceBreakdown?.widget ?? 0, color: "#FFA33A" },
        { label: "Équipe", count: sourceBreakdown?.staff ?? 0, color: "#1C1C1C" },
        { label: "Import", count: sourceBreakdown?.imported ?? 0, color: "#C6C6CC" },
      ]
    : [
        {
          label: "Confirmées & arrivées",
          count: kpis.confirmedCount + kpis.checkedInCount,
          color: "#FF8604",
        },
        { label: "En attente", count: kpis.pendingCount, color: "#FFA33A" },
        {
          label: "Placées & clôturées",
          count: kpis.seatedCount + kpis.completedCount,
          color: "#1C1C1C",
        },
        {
          label: "Annulées / refusées",
          count: kpis.canceledCount + kpis.rejectedCount + kpis.noShowCount,
          color: "#C6C6CC",
        },
      ];

  const total = segments.reduce((sum, s) => sum + s.count, 0);
  const animatedTotal = useAnimatedSvgCount(total);

  let cumulativePct = 0;
  const arcs = segments.map((seg) => {
    const pct = total > 0 ? (seg.count / total) * 100 : 0;
    const offset = -cumulativePct;
    cumulativePct += pct;
    return { ...seg, pct, offset };
  });

  return (
    <Card className="flex min-w-0 flex-col justify-between">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-flex h-7 w-7 items-center justify-center rounded-[8px] bg-[var(--ros-brand-cream)] text-[var(--ros-brand-primary)]"
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M10 3a9 9 0 1 0 11 11H10V3Zm4-1v8h8a9 9 0 0 0-8-8Z" />
            </svg>
          </span>
          <h2 className="text-sm font-bold tracking-tight text-[var(--ros-ink)] sm:text-base">
            {useSources ? "Origine des réservations" : "Répartition par statut"}
          </h2>
        </div>
        <span className="text-xs font-medium text-[var(--ros-text-muted)]">{periodLabel}</span>
      </div>

      <div
        className="mt-3 flex flex-1 flex-col items-center justify-center gap-4 sm:flex-row lg:flex-col 2xl:flex-row"
        onMouseLeave={() => setActiveIdx(null)}
      >
        <svg
          viewBox="0 0 144 144"
          role="img"
          aria-label={`${
            useSources ? "Origine des" : "Répartition des"
          } ${total} réservations : ${arcs
            .map((a) => `${a.label} ${Math.round(a.pct)}%`)
            .join(", ")}`}
          className="h-[132px] w-[132px] shrink-0"
        >
          <g className="ros-anim-donut-ring">
            <circle cx="72" cy="72" r="50" fill="none" stroke="#F4F4F5" strokeWidth="16" />
            {arcs.map((arc, idx) =>
              arc.pct > 0 ? (
                <circle
                  key={arc.label}
                  cx="72"
                  cy="72"
                  r="50"
                  fill="none"
                  stroke={arc.color}
                  strokeWidth={activeIdx === idx ? 19 : 16}
                  strokeOpacity={activeIdx === null || activeIdx === idx ? 1 : 0.4}
                  pathLength={100}
                  strokeDasharray={`${arc.pct} ${100 - arc.pct}`}
                  strokeDashoffset={arc.offset}
                  transform="rotate(-90 72 72)"
                  onMouseEnter={() => setActiveIdx(idx)}
                  style={{
                    transition:
                      "stroke-dasharray 280ms cubic-bezier(0.22, 1, 0.36, 1), stroke-dashoffset 280ms cubic-bezier(0.22, 1, 0.36, 1), stroke-width 150ms ease, stroke-opacity 150ms ease",
                  }}
                  className="cursor-pointer"
                />
              ) : null,
            )}
          </g>
          <text
            x="72"
            y="73"
            textAnchor="middle"
            fontSize="24"
            fontWeight="800"
            fill="#111111"
            className="ros-sensitive tabular-nums"
          >
            {activeIdx !== null && arcs[activeIdx] ? arcs[activeIdx]!.count : animatedTotal}
          </text>
          <text x="72" y="90" textAnchor="middle" fontSize="10" fill="#6B6B70">
            {activeIdx !== null && arcs[activeIdx] ? arcs[activeIdx]!.label : "Réservations"}
          </text>
        </svg>

        <ul className="grid w-full flex-1 gap-1.5 text-xs">
          {arcs.map((arc, idx) => {
            const highlighted = activeIdx === idx;
            return (
              <li key={arc.label}>
                <button
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onFocus={() => setActiveIdx(idx)}
                  onBlur={() => setActiveIdx((prev) => (prev === idx ? null : prev))}
                  onClick={() => setActiveIdx((prev) => (prev === idx ? null : idx))}
                  aria-pressed={highlighted}
                  className={`grid w-full grid-cols-[10px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-[8px] px-2 py-1 text-left transition-colors duration-150 ${
                    highlighted ? "bg-[var(--ros-bg)]" : "hover:bg-[var(--ros-bg)]/70"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: arc.color }}
                  />
                  <span
                    className={`truncate ${
                      highlighted
                        ? "font-semibold text-[var(--ros-ink)]"
                        : "text-[var(--ros-text-muted)]"
                    }`}
                  >
                    {arc.label}
                  </span>
                  <strong className="font-bold tabular-nums text-[var(--ros-ink)]">
                    {total > 0 ? `${Math.round(arc.pct)}%` : "0%"}
                  </strong>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </Card>
  );
}
