import React from "react";
import { Image, type ImageStyle, type StyleProp } from "react-native";
import djiDarkLogo from "../../assets/brand/dji-dark.png";
import djiLightLogo from "../../assets/brand/dji-light.png";

export interface BrandLogoProps {
  /**
   * "light" = lettres blanches + apostrophe orange (pour fond sombre Obsidian) ;
   * "dark"  = lettres noires + apostrophe orange (pour fond clair).
   */
  tone?: "light" | "dark";
  /** Hauteur d'affichage en dp (largeur calculée selon le ratio exact 386 / 120). */
  height?: number;
  style?: StyleProp<ImageStyle>;
}

const LOGO_ASPECT_RATIO = 386 / 120;

/**
 * Logo officiel DJI' (typographie géométrique + apostrophe orange #FF8604),
 * strictement sans icône additionnelle.
 */
export function BrandLogo({ tone = "light", height = 34, style }: BrandLogoProps) {
  const width = Math.round(height * LOGO_ASPECT_RATIO);
  const source = tone === "dark" ? djiDarkLogo : djiLightLogo;

  return (
    <Image
      source={source}
      accessibilityRole="image"
      accessibilityLabel="DJI'"
      resizeMode="contain"
      style={[{ width, height }, style]}
    />
  );
}
