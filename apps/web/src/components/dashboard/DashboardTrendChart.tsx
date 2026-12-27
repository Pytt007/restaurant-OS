"use client";

import type { DashboardResponseData } from "@ros/contracts";
import { Card, EmptyState, SegmentedTabs } from "@ros/ui";
import { useState } from "react";

export interface DashboardTrendChartProps {
  timeline: DashboardResponseData["timeline"];
  range: "day" | "week";
  timezone: string;
  periodSummary: string;
}

/**
 * Graphique aire/courbe SVG interactif basé à 100 % sur `data.timeline` (PostgreSQL).
 * Permet de basculer entre le nombre de réservations et le volume de couverts attendus.
 */
export function DashboardTrendChart({
  timeline,
  range,
  timezone,
  periodSummary,
}: DashboardTrendChartProps) {
  const [metric, setMetric] = useState<"reservations" | "covers">("reservations");
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const values = timeline.map((b) =>
    metric === "reservations" ? b.reservationsCount : b.coversCount,
  );
  const totalValue = values.reduce((sum, v) => sum + v, 0);
  const rawMax = values.reduce((m, v) => Math.max(m, v), 0);
  const niceMax = rawMax <= 3 ? Math.max(3, rawMax) : Math.ceil(rawMax / 5) * 5;

  const svgWidth = 520;
  const svgHeight = 166;
  const plotLeft = 34;
  const plotRight = 498;
  const plotTop = 22;
  const plotBottom = 140;
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;

  const points = timeline.map((bucket, idx) => {
    const val = values[idx] ?? 0;
    const x =
      timeline.length === 1
        ? plotLeft + plotWidth / 2
        : plotLeft + (idx / (timeline.length - 1)) * plotWidth;
    const y = plotBottom - (niceMax > 0 ? (val / niceMax) * plotHeight : 0);
    return {
      bucket,
      val,
      x: Number(x.toFixed(1)),
      y: Number(y.toFixed(1)),
    };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`)
    .join(" ");
  const areaPath =
    points.length > 0
      ? `${linePath} L${points[points.length - 1]!.x},${plotBottom} H${points[0]!.x} Z`
      : "";

  // Point mis en avant : le pic de la série (ou dernier point non nul)
  let peakIndex = 0;
  for (let i = 1; i < points.length; i += 1) {
    if (points[i]!.val >= points[peakIndex]!.val) {
      peakIndex = i;
    }
  }
  const peakPoint = points[peakIndex];

  // Limite le nombre de libellés d'abscisse affichés pour éviter tout chevauchement sur 24 tranches
  const labelStride = timeline.length > 14 ? 3 : timeline.length > 8 ? 2 : 1;

  return (
    <Card className="flex min-w-0 flex-col justify-between">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-[var(--ros-brand-cream)] text-[var(--ros-brand-primary)]"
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
                <path d="M4 3v18h17M9 16v-5m5 5V6m5 10v-7" />
              </svg>
            </span>
            <h2 className="text-sm font-bold tracking-tight text-[var(--ros-ink)] sm:text-base">
              Évolution du service ({range === "day" ? "par heure locale" : "par jour"})
            </h2>
          </div>
          <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
            {periodSummary} · Fuseau {timezone}
          </p>
        </div>

        <SegmentedTabs
          ariaLabel="Indicateur du graphique d'évolution"
          value={metric}
          onChange={setMetric}
          className="shrink-0"
          options={[
            { value: "reservations", label: "Réservations" },
            { value: "covers", label: "Couverts" },
          ]}
        />
      </div>

      {timeline.length === 0 || totalValue === 0 ? (
        <div className="mt-4">
          <EmptyState
            title="Aucune arrivée prévue sur cette période"
            description="La courbe horaire ou journalière s'affiche automatiquement dès qu'une réservation active est enregistrée."
          />
        </div>
      ) : (
        <div key={`${range}-${metric}`} className="ros-anim-panel-swap mt-3 overflow-x-auto">
          <svg
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            role="img"
            aria-label={`${
              metric === "reservations" ? "Réservations" : "Couverts attendus"
            } sur ${periodSummary} : total ${totalValue}`}
            className="h-auto max-h-[210px] w-full"
            onMouseLeave={() => setActiveIndex(null)}
          >
            <defs>
              <linearGradient id="ros-trend-area" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#FF8604" stopOpacity="0.28" />
                <stop offset="100%" stopColor="#FF8604" stopOpacity="0" />
              </linearGradient>
            </defs>

            {/* Grille horizontale pointillée */}
            {[0, 1, 2, 3].map((step) => {
              const y = plotBottom - (step / 3) * plotHeight;
              const tickVal = Math.round((niceMax * step) / 3);
              return (
                <g key={step}>
                  <line
                    x1={plotLeft}
                    x2={plotRight}
                    y1={y}
                    y2={y}
                    stroke="#EFEFF1"
                    strokeWidth="1"
                    strokeDasharray="3 4"
                  />
                  <text
                    x={4}
                    y={y + 3}
                    fontSize="10"
                    fill="#8A8A93"
                    className="tabular-nums"
                  >
                    {tickVal}
                  </text>
                </g>
              );
            })}

            {/* Aire et courbe avec tracé progressif (<= 320ms, sans rejeu au rafraîchissement) */}
            {points.length > 1 ? (
              <>
                <path
                  d={areaPath}
                  fill="url(#ros-trend-area)"
                  className="ros-anim-area-fade transition-[opacity] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
                />
                <path
                  d={linePath}
                  pathLength={1}
                  fill="none"
                  stroke="#F1AD33"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="ros-anim-line-draw transition-[stroke-opacity] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
                />
              </>
            ) : null}

            {/* Points interactifs (survol + focus clavier) et libellés d'abscisse */}
            {points.map((pt, idx) => {
              const isFocused = activeIndex === idx;
              const isPeak = activeIndex === null && idx === peakIndex && pt.val > 0;
              const highlighted = isFocused || isPeak;
              const showLabel =
                idx === 0 || idx === points.length - 1 || idx % labelStride === 0;
              const shortLabel = pt.bucket.label.endsWith(":00")
                ? `${pt.bucket.label.slice(0, 2)}h`
                : pt.bucket.label;
              return (
                <g
                  key={pt.bucket.startsAtUtc}
                  data-hour-bucket={pt.bucket.label}
                  tabIndex={0}
                  role="button"
                  aria-label={`${pt.bucket.label} : ${pt.bucket.reservationsCount} réservation(s), ${pt.bucket.coversCount} couvert(s)`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onFocus={() => setActiveIndex(idx)}
                  onBlur={() => setActiveIndex((prev) => (prev === idx ? null : prev))}
                  onClick={() => setActiveIndex((prev) => (prev === idx ? null : idx))}
                  className="cursor-pointer outline-none"
                >
                  {/* Zone de détection élargie pour le survol et le tactile */}
                  <circle cx={pt.x} cy={pt.y} r={14} fill="transparent" />
                  {highlighted ? (
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={9}
                      fill="#FF8604"
                      fillOpacity={0.18}
                      className="transition-opacity duration-150"
                    />
                  ) : null}
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={highlighted ? 4.8 : pt.val > 0 ? 3.2 : 2.2}
                    fill={highlighted ? "#181818" : "#FF8604"}
                    stroke={highlighted ? "#FFA33A" : "#FFFFFF"}
                    strokeWidth={highlighted ? 2 : 1.5}
                    className="transition-all duration-150"
                  />
                  {showLabel ? (
                    <text
                      x={pt.x}
                      y={157}
                      textAnchor="middle"
                      fontSize="10"
                      fill={isFocused ? "#111111" : "#7A7A84"}
                      fontWeight={isFocused ? "700" : "500"}
                      className="tabular-nums transition-colors duration-150"
                    >
                      {shortLabel}
                    </text>
                  ) : null}
                </g>
              );
            })}

            {/* Tooltip flottant accessible (survol/focus clavier ou pic par défaut) */}
            {(() => {
              const targetPoint =
                activeIndex !== null ? points[activeIndex] : peakPoint && peakPoint.val > 0 ? peakPoint : null;
              if (!targetPoint) return null;
              const isInteractive = activeIndex !== null;
              const tooltipLabel = isInteractive
                ? `${targetPoint.bucket.label} · ${targetPoint.bucket.reservationsCount} rés. · ${targetPoint.bucket.coversCount} couv.`
                : String(targetPoint.val);
              const boxW = isInteractive ? Math.max(138, tooltipLabel.length * 5.6 + 16) : 44;
              const boxX = Math.min(Math.max(targetPoint.x - boxW / 2, plotLeft), plotRight - boxW);
              const boxY = Math.max(2, targetPoint.y - 28);
              return (
                <g pointerEvents="none" data-chart-tooltip="true">
                  <rect
                    x={boxX}
                    y={boxY}
                    width={boxW}
                    height={21}
                    rx={6}
                    fill="#181818"
                  />
                  <text
                    x={boxX + boxW / 2}
                    y={boxY + 14}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    fill="#FFA33A"
                    className="ros-sensitive tabular-nums"
                  >
                    {tooltipLabel}
                  </text>
                </g>
              );
            })()}
          </svg>
        </div>
      )}
    </Card>
  );
}
