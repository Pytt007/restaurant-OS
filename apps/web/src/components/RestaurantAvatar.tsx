"use client";

import { useEffect, useState } from "react";

export function computeRestaurantMonogram(name: string): string {
  const cleaned = name
    .replace(/['’]/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean);
  const significant = cleaned.filter(
    (w) => !/^(le|la|les|l|de|du|des|au|aux|chez|restaurant)$/i.test(w),
  );
  const words = significant.length > 0 ? significant : cleaned;
  if (words.length === 0) return "R";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0] ?? ""}${words[1]![0] ?? ""}`.toUpperCase();
}

const SIZE_CLASSES = {
  xs: "h-6 w-6 rounded-[7px] text-[10px]",
  sm: "h-8 w-8 rounded-[9px] text-xs",
  md: "h-10 w-10 rounded-[11px] text-xs",
  lg: "h-12 w-12 rounded-[13px] text-sm",
  xl: "h-16 w-16 rounded-[15px] text-base",
} as const;

export interface RestaurantAvatarProps {
  name: string;
  logoUrl?: string | null | undefined;
  size?: keyof typeof SIZE_CLASSES;
  className?: string;
}

/**
 * Affiche le logo personnalisé du restaurant lorsqu'il est configuré,
 * ou un monogramme DJI'DÈDI (#FF8604) net en repli automatique.
 */
export function RestaurantAvatar({
  name,
  logoUrl,
  size = "md",
  className = "",
}: RestaurantAvatarProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [logoUrl]);

  const sizeClass = SIZE_CLASSES[size];

  if (logoUrl && !failed) {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center overflow-hidden border border-black/10 bg-white shadow-xs ${sizeClass} ${className}`.trim()}
      >
        <img
          src={logoUrl}
          alt={`Logo ${name}`}
          onError={() => setFailed(true)}
          className="h-full w-full object-contain p-0.5"
        />
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center bg-[var(--ros-brand-accent)] font-extrabold tracking-tight text-[#111111] shadow-[0_4px_14px_rgba(255,134,4,0.28)] ${sizeClass} ${className}`.trim()}
    >
      {computeRestaurantMonogram(name)}
    </span>
  );
}
