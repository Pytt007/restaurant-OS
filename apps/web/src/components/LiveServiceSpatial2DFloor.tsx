"use client";

import { getIntlLocale, useI18n } from "@/lib/i18n";
import type {
  LiveFloorTableItemDto,
  LiveServiceReservationCardDto,
} from "@ros/contracts";
import { useId, useState, type DragEvent } from "react";

export interface LiveZoneViewBox {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

/**
 * Calcule automatiquement une viewBox SVG ajustée aux coordonnées spatiales 2D des tables
 * d'une zone afin d'éviter tout débordement ou grand vide sur tablette.
 */
export function computeLiveZoneViewBox(
  tables: ReadonlyArray<Pick<LiveFloorTableItemDto, "posX" | "posY" | "width" | "height">>,
  fallbackWidth = 1000,
  fallbackHeight = 620,
): LiveZoneViewBox {
  if (tables.length === 0) {
    return {
      minX: 0,
      minY: 0,
      width: Math.max(520, fallbackWidth),
      height: Math.max(320, fallbackHeight),
    };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const t of tables) {
    const w = Math.max(88, Number(t.width) || 140);
    const h = Math.max(68, Number(t.height) || 96);
    const x = Number(t.posX) || 0;
    const y = Number(t.posY) || 0;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + w > maxX) maxX = x + w;
    if (y + h > maxY) maxY = y + h;
  }

  const pad = 44;
  const rawW = maxX - minX + pad * 2;
  const rawH = maxY - minY + pad * 2;

  return {
    minX: Math.floor(minX - pad),
    minY: Math.floor(minY - pad),
    width: Math.max(520, Math.ceil(rawW)),
    height: Math.max(300, Math.ceil(rawH)),
  };
}

function formatShortTime(iso: string, timeZone: string, locale: "fr" | "en"): string {
  try {
    return new Intl.DateTimeFormat(getIntlLocale(locale), {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso.slice(11, 16);
  }
}

function truncateText(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  return `${value.slice(0, Math.max(1, maxLen - 1))}…`;
}

export interface LiveServiceSpatial2DFloorProps {
  zones: ReadonlyArray<{
    id: string;
    name: string;
    planWidth: number;
    planHeight: number;
  }>;
  tables: ReadonlyArray<LiveFloorTableItemDto>;
  selectedZoneId: string;
  selectedTableId: string | null;
  reservationById: ReadonlyMap<string, LiveServiceReservationCardDto>;
  timezone: string;
  /** Réservation actuellement glissée (souris) ou en cours de placement tactile (tablette) */
  activePlacementReservation: LiveServiceReservationCardDto | null;
  onSelectTable: (table: LiveFloorTableItemDto) => void;
  onDropReservationOnTable: (
    reservationId: string,
    table: LiveFloorTableItemDto,
  ) => void;
}

export function LiveServiceSpatial2DFloor({
  zones,
  tables,
  selectedZoneId,
  selectedTableId,
  reservationById,
  timezone,
  activePlacementReservation,
  onSelectTable,
  onDropReservationOnTable,
}: LiveServiceSpatial2DFloorProps) {
  const { locale, tr } = useI18n();
  const basePatternId = useId();
  const [dragOverTableId, setDragOverTableId] = useState<string | null>(null);

  const displayedZones =
    selectedZoneId === "all"
      ? zones.filter((z) => tables.some((t) => t.zoneId === z.id))
      : zones.filter((z) => z.id === selectedZoneId);

  function handleDragOver(e: DragEvent<SVGGElement>, tableId: string) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverTableId !== tableId) {
      setDragOverTableId(tableId);
    }
  }

  function handleDrop(e: DragEvent<SVGGElement>, table: LiveFloorTableItemDto) {
    e.preventDefault();
    setDragOverTableId(null);
    const droppedResId =
      e.dataTransfer.getData("application/x-ros-reservation-id") ||
      e.dataTransfer.getData("text/plain");
    if (droppedResId) {
      onDropReservationOnTable(droppedResId, table);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {displayedZones.map((zone, zoneIdx) => {
        const zoneTables = tables.filter((t) => t.zoneId === zone.id);
        const vb = computeLiveZoneViewBox(zoneTables, zone.planWidth, zone.planHeight);
        const patternId = `${basePatternId}-grid-${zoneIdx}`;

        return (
          <div
            key={zone.id}
            className="overflow-hidden rounded-[14px] border border-[var(--ros-border)] bg-[var(--ros-bg)]"
          >
            {selectedZoneId === "all" && displayedZones.length > 1 ? (
              <div className="flex items-center justify-between border-b border-[var(--ros-border)] bg-[var(--ros-surface)] px-3.5 py-2">
                <span className="text-xs font-extrabold tracking-wide text-[var(--ros-ink)] uppercase">
                  {zone.name}
                </span>
                <span className="text-[11px] font-medium text-[var(--ros-text-muted)]">
                  {zoneTables.filter((t) => t.liveStatus === "free").length}/
                  {zoneTables.length} {tr("libres", "free")}
                </span>
              </div>
            ) : null}

            <svg
              viewBox={`${vb.minX} ${vb.minY} ${vb.width} ${vb.height}`}
              role="img"
              aria-label={`${tr("Plan 2D en direct", "Live 2D floor plan")} — ${zone.name}`}
              className="block h-auto max-h-[540px] min-h-[270px] w-full select-none"
            >
              <defs>
                <pattern
                  id={patternId}
                  width="24"
                  height="24"
                  patternUnits="userSpaceOnUse"
                >
                  <circle cx="2" cy="2" r="1.15" fill="rgba(120,120,128,0.22)" />
                </pattern>
              </defs>

              {/* Fond quadrillé architectural */}
              <rect
                x={vb.minX}
                y={vb.minY}
                width={vb.width}
                height={vb.height}
                fill={`url(#${patternId})`}
              />

              {zoneTables.map((table) => {
                const w = Math.max(96, Number(table.width) || 140);
                const h = Math.max(72, Number(table.height) || 96);
                const x = Number(table.posX) || 0;
                const y = Number(table.posY) || 0;
                const cx = x + w / 2;
                const cy = y + h / 2;

                const activeRes = table.activeReservationId
                  ? reservationById.get(table.activeReservationId)
                  : null;
                const isSelected = selectedTableId === table.id;
                const isDragOver = dragOverTableId === table.id;
                const isPlacementCandidate =
                  activePlacementReservation !== null && table.liveStatus === "free";
                const capacityFits =
                  !activePlacementReservation ||
                  (activePlacementReservation.partySize >= table.minCapacity &&
                    activePlacementReservation.partySize <= table.maxCapacity);

                const hasAlert = Boolean(
                  activeRes &&
                    (activeRes.crmTags.includes("vip") ||
                      activeRes.crmTags.includes("allergies") ||
                      Boolean(activeRes.dietaryNotes) ||
                      activeRes.preorderItemsCount > 0),
                );

                // Palette temps réel haute lisibilité (clair & sombre)
                let fill = "#FFFFFF";
                let stroke = "#16A34A";
                let statusText = table.nextReservationAt
                  ? `${tr("Libre →", "Free →")} ${formatShortTime(
                      table.nextReservationAt,
                      timezone,
                      locale,
                    )}`
                  : tr("Libre", "Free");
                let statusColor = "#15803D";
                let subText = table.nextReservationAt
                  ? `${tr("2e serv.", "Next")} ${formatShortTime(
                      table.nextReservationAt,
                      timezone,
                      locale,
                    )}${
                      table.nextReservationPartySize
                        ? ` (${table.nextReservationPartySize}p)`
                        : ""
                    }`
                  : `${table.minCapacity}–${table.maxCapacity} ${tr("p.", "g.")}`;

                if (table.liveStatus === "seated") {
                  fill = "#FFF4E5";
                  stroke = "#FF8604";
                  statusColor = "#9A3412";
                  statusText = activeRes
                    ? truncateText(`${activeRes.guestName} (${activeRes.partySize}p)`, 16)
                    : tr("Installée", "Seated");
                  subText =
                    activeRes && activeRes.preorderItemsCount > 0
                      ? `${tr("En repas", "Dining")} · 🍽 ${activeRes.preorderItemsCount}`
                      : tr("En repas", "Dining");
                } else if (
                  table.liveStatus === "checked_in" ||
                  table.liveStatus === "upcoming"
                ) {
                  fill = "#EFF6FF";
                  stroke = "#2563EB";
                  statusColor = "#1D4ED8";
                  statusText = activeRes
                    ? truncateText(`${activeRes.guestName} (${activeRes.partySize}p)`, 16)
                    : tr("Attendue", "Upcoming");
                  subText = activeRes
                    ? `${table.liveStatus === "checked_in" ? tr("Arrivé · ", "Here · ") : ""}${formatShortTime(
                        activeRes.startsAt,
                        timezone,
                        locale,
                      )}`
                    : "";
                } else if (table.liveStatus === "blocked") {
                  fill = "#FEF2F2";
                  stroke = "#DC2626";
                  statusColor = "#B91C1C";
                  statusText = truncateText(
                    table.blockReason ?? tr("Bloquée", "Blocked"),
                    16,
                  );
                  subText = tr("Indisponible", "Unavailable");
                }

                return (
                  <g
                    key={table.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`${table.label} (${table.maxCapacity}p) — ${statusText}`}
                    onClick={() => onSelectTable(table)}
                    onKeyDown={(ev) => {
                      if (ev.key === "Enter" || ev.key === " ") {
                        ev.preventDefault();
                        onSelectTable(table);
                      }
                    }}
                    onDragOver={(ev) => handleDragOver(ev, table.id)}
                    onDragEnter={(ev) => handleDragOver(ev, table.id)}
                    onDragLeave={() => {
                      if (dragOverTableId === table.id) setDragOverTableId(null);
                    }}
                    onDrop={(ev) => handleDrop(ev, table)}
                    className="cursor-pointer focus:outline-none"
                  >
                    {/* Halo de sélection ou de cible Drag & Drop / Placement tactile */}
                    {isSelected || isDragOver || isPlacementCandidate ? (
                      table.shape === "round" ? (
                        <ellipse
                          cx={cx}
                          cy={cy}
                          rx={w / 2 + 6}
                          ry={h / 2 + 6}
                          fill="none"
                          stroke={
                            isDragOver
                              ? "#FF8604"
                              : isPlacementCandidate
                                ? capacityFits
                                  ? "#FF8604"
                                  : "#9CA3AF"
                                : "#0F0F10"
                          }
                          strokeWidth={isDragOver ? 3.5 : 2.5}
                          strokeDasharray={
                            isDragOver || isPlacementCandidate ? "6 4" : undefined
                          }
                        />
                      ) : (
                        <rect
                          x={x - 6}
                          y={y - 6}
                          width={w + 12}
                          height={h + 12}
                          rx={18}
                          fill="none"
                          stroke={
                            isDragOver
                              ? "#FF8604"
                              : isPlacementCandidate
                                ? capacityFits
                                  ? "#FF8604"
                                  : "#9CA3AF"
                                : "#0F0F10"
                          }
                          strokeWidth={isDragOver ? 3.5 : 2.5}
                          strokeDasharray={
                            isDragOver || isPlacementCandidate ? "6 4" : undefined
                          }
                        />
                      )
                    ) : null}

                    {/* Chaises décoratives subtiles autour de la table */}
                    {table.shape === "booth" ? (
                      <>
                        <rect
                          x={x - 5}
                          y={y + 8}
                          width={6}
                          height={h - 16}
                          rx={3}
                          fill={stroke}
                          opacity={0.45}
                        />
                        <rect
                          x={x + w - 1}
                          y={y + 8}
                          width={6}
                          height={h - 16}
                          rx={3}
                          fill={stroke}
                          opacity={0.45}
                        />
                      </>
                    ) : (
                      <>
                        <rect
                          x={cx - 18}
                          y={y - 5}
                          width={36}
                          height={4}
                          rx={2}
                          fill={stroke}
                          opacity={0.38}
                        />
                        <rect
                          x={cx - 18}
                          y={y + h + 1}
                          width={36}
                          height={4}
                          rx={2}
                          fill={stroke}
                          opacity={0.38}
                        />
                      </>
                    )}

                    {/* Plateau principal selon la forme réelle */}
                    {table.shape === "round" ? (
                      <ellipse
                        cx={cx}
                        cy={cy}
                        rx={w / 2}
                        ry={h / 2}
                        fill={fill}
                        stroke={stroke}
                        strokeWidth={2.4}
                      />
                    ) : (
                      <rect
                        x={x}
                        y={y}
                        width={w}
                        height={h}
                        rx={table.shape === "square" ? 12 : 15}
                        fill={fill}
                        stroke={stroke}
                        strokeWidth={2.4}
                      />
                    )}

                    {/* Nom de table + Capacité */}
                    <text
                      x={x + 14}
                      y={y + 24}
                      fill="#111111"
                      fontSize="14"
                      fontWeight="800"
                    >
                      {truncateText(table.label, 8)}
                    </text>
                    <text
                      x={x + 14}
                      y={y + 38}
                      fill="#6B7280"
                      fontSize="10.5"
                      fontWeight="700"
                    >
                      {table.maxCapacity}p
                    </text>

                    {/* Pastille chrono repas (Obsidian & Ambre) ou étoile VIP/Allergie */}
                    {table.liveStatus === "seated" &&
                    table.elapsedSeatedMinutes !== null ? (
                      <g>
                        <rect
                          x={x + w - 54}
                          y={y + 9}
                          width={44}
                          height={20}
                          rx={10}
                          fill="#0F0F10"
                        />
                        <text
                          x={x + w - 32}
                          y={y + 22.5}
                          textAnchor="middle"
                          fill="#FFA33A"
                          fontSize="10"
                          fontWeight="800"
                        >
                          {table.elapsedSeatedMinutes}m
                        </text>
                      </g>
                    ) : hasAlert ? (
                      <g>
                        <circle cx={x + w - 18} cy={y + 18} r={9} fill="#FF8604" />
                        <text
                          x={x + w - 18}
                          y={y + 22}
                          textAnchor="middle"
                          fill="#FFFFFF"
                          fontSize="10.5"
                          fontWeight="800"
                        >
                          ★
                        </text>
                      </g>
                    ) : null}

                    {/* Statut client en bas du plateau */}
                    <text
                      x={x + 14}
                      y={y + h - 22}
                      fill={statusColor}
                      fontSize="11.5"
                      fontWeight="700"
                    >
                      {statusText}
                    </text>
                    {subText ? (
                      <text
                        x={x + 14}
                        y={y + h - 9}
                        fill="#6B7280"
                        fontSize="10"
                        fontWeight="600"
                      >
                        {truncateText(subText, 20)}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </svg>
          </div>
        );
      })}
    </div>
  );
}
