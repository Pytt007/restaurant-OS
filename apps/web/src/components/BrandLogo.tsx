export interface BrandLogoProps {
  /** "full" affiche le logo complet DJI'DÈDI ; "short" affiche la marque courte DJI'. */
  variant?: "full" | "short";
  /** "light" = lettres blanches (pour fonds sombres) ; "dark" = lettres noires (pour fonds clairs). */
  tone?: "light" | "dark";
  /** Hauteur d'affichage en pixels (largeur calculée automatiquement selon le ratio exact). */
  height?: number;
  className?: string;
}

const BRAND_ASSETS = {
  full: {
    light: { src: "/brand/djidedi-light.png", ratio: 612 / 120, alt: "DJI'DÈDI" },
    dark: { src: "/brand/djidedi-dark.png", ratio: 612 / 120, alt: "DJI'DÈDI" },
  },
  short: {
    light: { src: "/brand/dji-light.png", ratio: 386 / 120, alt: "DJI'" },
    dark: { src: "/brand/dji-dark.png", ratio: 386 / 120, alt: "DJI'" },
  },
} as const;

export function BrandLogo({
  variant = "full",
  tone = "dark",
  height = 28,
  className = "",
}: BrandLogoProps) {
  const asset = BRAND_ASSETS[variant][tone];
  const width = Math.round(height * asset.ratio);

  return (
    <img
      src={asset.src}
      alt={asset.alt}
      width={width}
      height={height}
      decoding="async"
      className={`block shrink-0 object-contain select-none ${className}`.trim()}
      style={{ height: `${height}px`, width: "auto" }}
    />
  );
}
