/**
 * Palette DJI' (Obsidian & Orange #FF8604) synchronisée avec `packages/ui/src/tokens.css`.
 * Supporte le mode clair (par défaut) et le mode sombre complet.
 */
export interface RosMobilePalette {
  shellBg: string;
  shellFrame: string;
  shellSidebar: string;
  shellSurface: string;
  shellActive: string;
  shellBorder: string;
  shellText: string;
  shellMuted: string;

  brandPrimary: string;
  brandPrimaryHover: string;
  brandAccent: string;
  brandGold: string;
  brandCream: string;
  onPrimary: string;
  onBrandAccent: string;

  logoBackdrop: string;
  cameraOverlay: string;
  onCamera: string;

  bg: string;
  surface: string;
  surfaceSubtle: string;
  ink: string;
  textMuted: string;
  border: string;
  borderSubtle: string;

  success: string;
  successBg: string;
  successBorder: string;

  pending: string;
  pendingBg: string;
  pendingBorder: string;

  danger: string;
  dangerBg: string;
  dangerBorder: string;
  onDanger: string;

  info: string;
  infoBg: string;
  infoBorder: string;

  neutral: string;
  neutralBg: string;
  neutralBorder: string;
}

export const ROS_LIGHT_TOKENS: RosMobilePalette = {
  // Encadrement sombre Obsidian (aligné sur packages/ui/src/tokens.css)
  shellBg: "#0F0F10",
  shellFrame: "#161617",
  shellSidebar: "#0B0B0C",
  shellSurface: "#202021",
  shellActive: "#2C2C2B",
  shellBorder: "rgba(255, 255, 255, 0.09)",
  shellText: "#E4E4E7",
  shellMuted: "#A8A8AD",

  // Marque DJI' (Orange #FF8604)
  brandPrimary: "#D96B00",
  brandPrimaryHover: "#B85600",
  brandAccent: "#FF8604",
  brandGold: "#FFA33A",
  brandCream: "#FFF6EB",
  onPrimary: "#FFFFFF",
  onBrandAccent: "#111111",

  logoBackdrop: "#FFFFFF",
  cameraOverlay: "rgba(15, 15, 16, 0.74)",
  onCamera: "#FFFFFF",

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

  neutral: "#27272A",
  neutralBg: "#F4F4F5",
  neutralBorder: "#E4E4E7",
};

export const ROS_DARK_TOKENS: RosMobilePalette = {
  shellBg: "#0F0F10",
  shellFrame: "#161617",
  shellSidebar: "#0B0B0C",
  shellSurface: "#202021",
  shellActive: "#2C2C2B",
  shellBorder: "rgba(255, 255, 255, 0.09)",
  shellText: "#E4E4E7",
  shellMuted: "#A8A8AD",

  brandPrimary: "#FF8604",
  brandPrimaryHover: "#FFA33A",
  brandAccent: "#FF8604",
  brandGold: "#FFA33A",
  brandCream: "rgba(255, 134, 4, 0.14)",
  onPrimary: "#FFFFFF",
  onBrandAccent: "#111111",

  logoBackdrop: "#FFFFFF",
  cameraOverlay: "rgba(15, 15, 16, 0.78)",
  onCamera: "#FFFFFF",

  bg: "#0E0E10",
  surface: "#17171A",
  surfaceSubtle: "#1D1D21",
  ink: "#F4F4F5",
  textMuted: "#A1A1AA",
  border: "#2B2B31",
  borderSubtle: "#232329",

  success: "#4ADE80",
  successBg: "rgba(20, 121, 75, 0.22)",
  successBorder: "rgba(74, 222, 128, 0.32)",

  pending: "#FBBF24",
  pendingBg: "rgba(150, 80, 0, 0.28)",
  pendingBorder: "rgba(251, 191, 36, 0.34)",

  danger: "#FB7185",
  dangerBg: "rgba(169, 53, 76, 0.24)",
  dangerBorder: "rgba(251, 113, 133, 0.36)",
  onDanger: "#FFFFFF",

  info: "#60A5FA",
  infoBg: "rgba(45, 85, 151, 0.28)",
  infoBorder: "rgba(96, 165, 250, 0.34)",

  neutral: "#E4E4E7",
  neutralBg: "#242429",
  neutralBorder: "#34343B",
};

/** Alias par défaut (mode clair) pour rétrocompatibilité des imports statiques. */
export const ROS_TOKENS = ROS_LIGHT_TOKENS;

/**
 * Noms de police Plus Jakarta Sans chargés localement via `expo-font` (alignés sur le Web).
 * Aucun import `.ttf` ici pour rester compatible avec Vitest (environnement Node).
 */
export const ROS_FONTS = {
  regular: "PlusJakartaSans-Regular",
  medium: "PlusJakartaSans-Medium",
  semibold: "PlusJakartaSans-SemiBold",
  bold: "PlusJakartaSans-Bold",
  extrabold: "PlusJakartaSans-ExtraBold",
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
