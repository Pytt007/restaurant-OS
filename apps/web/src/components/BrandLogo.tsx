export interface BrandLogoProps {
  /** "full" et "short" affichent le logo officiel DJI' (lettres + apostrophe orange). */
  variant?: "full" | "short";
  /**
   * "light" = lettres blanches (fonds sombres) ;
   * "dark" = lettres noires (fonds clairs) ;
   * "auto" = bascule CSS instantanée via `html[data-theme="dark"]` sans flash avant hydratation.
   */
  tone?: "light" | "dark" | "auto";
  /** Hauteur d'affichage en pixels (largeur calculée automatiquement selon le ratio exact). */
  height?: number;
  className?: string;
}

const BRAND_ASSETS = {
  full: {
    light: { src: "/brand/dji-light.png", ratio: 386 / 120, alt: "DJI'" },
    dark: { src: "/brand/dji-dark.png", ratio: 386 / 120, alt: "DJI'" },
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
  if (tone === "auto") {
    const darkTextAsset = BRAND_ASSETS[variant].dark;
    const lightTextAsset = BRAND_ASSETS[variant].light;
    const width = Math.round(height * darkTextAsset.ratio);
    return (
      <>
        <img
          src={darkTextAsset.src}
          alt={darkTextAsset.alt}
          width={width}
          height={height}
          decoding="async"
          className={`ros-brand-logo-light-theme block shrink-0 object-contain select-none ${className}`.trim()}
          style={{ height: `${height}px`, width: "auto" }}
        />
        <img
          src={lightTextAsset.src}
          alt={lightTextAsset.alt}
          width={width}
          height={height}
          decoding="async"
          className={`ros-brand-logo-dark-theme block shrink-0 object-contain select-none ${className}`.trim()}
          style={{ height: `${height}px`, width: "auto" }}
        />
      </>
    );
  }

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
