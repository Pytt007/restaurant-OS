/**
 * Palette Obsidian & Ambre V0.4 synchronisée avec `packages/ui/src/tokens.css`.
 * Séparation stricte entre couleurs de marque et statuts métier.
 */
export const ROS_TOKENS = {
  // Encadrement sombre Obsidian
  shellBg: "#0F0F10",
  shellFrame: "#161617",
  shellSidebar: "#0B0B0C",
  shellSurface: "#202021",
  shellActive: "#2C2C2B",
  shellBorder: "rgba(255, 255, 255, 0.12)",
  shellText: "#E4E4E7",
  shellMuted: "#A8A8AD",

  // Marque Ambre & Or
  brandPrimary: "#B45309",
  brandPrimaryHover: "#92400E",
  brandAccent: "#F59E0B",
  brandGold: "#FBBF24",
  brandCream: "#FFF8EB",
  onPrimary: "#FFFFFF",

  // Surfaces claires
  bg: "#F7F7F8",
  surface: "#FFFFFF",
  surfaceSubtle: "#FAFAFB",
  ink: "#111111",
  textMuted: "#5E5E66",
  border: "#E8E8EB",
  borderSubtle: "#EFEFF1",

  // Statuts métier (jamais confondus avec les accents de marque)
  success: "#14794B",
  successBg: "#EAF7F1",
  successBorder: "#CBEAD9",

  pending: "#965000",
  pendingBg: "#FFF4DF",
  pendingBorder: "#F4DFC1",

  danger: "#A9354C",
  dangerBg: "#FDEDEF",
  dangerBorder: "#F5CED6",
  onDanger: "#FFFFFF",

  info: "#2D5597",
  infoBg: "#EAF0FF",
  infoBorder: "#C9DAFC",

  neutral: "#4B5563",
  neutralBg: "#F3F4F6",
  neutralBorder: "#E5E7EB",
} as const;

export const ROS_SPACING = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
} as const;

export const ROS_RADIUS = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  pill: 999,
} as const;
