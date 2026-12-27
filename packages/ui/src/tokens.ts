export const ROS_TOKENS = {
  brand: {
    primary: "#D96B00",
    primaryHover: "#B85600",
    accent: "#FF8604",
    gold: "#FFA33A",
    cream: "#FFF6EB",
    blue: "#2563EB",
    magenta: "#C026D3",
    orange: "#FF8604",
    onPrimary: "#FFFFFF",
  },
  action: {
    primaryBg: "#181818",
    primaryHover: "#2A241E",
    primaryText: "#FFA33A",
  },
  shell: {
    bg: "#0F0F10",
    frame: "#161617",
    sidebar: "#0B0B0C",
    surface: "#202021",
    active: "#2C2C2B",
    text: "#E4E4E7",
    muted: "#A8A8AD",
  },
  surface: {
    bg: "#F7F7F8",
    card: "#FFFFFF",
    subtle: "#FAFAFB",
    ink: "#111111",
    textMuted: "#5E5E66",
    border: "#E8E8EB",
  },
  status: {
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
  },
  neutralBadge: {
    bg: "#F4F4F5",
    text: "#27272A",
    border: "#E4E4E7",
    activeBorder: "#D4D4D8",
  },
  radius: {
    shell: "25px",
    main: "19px",
    card: "15px",
    control: "11px",
    panel: "12px",
    icon: "9px",
  },
  breakpointsPx: {
    mobileSmall: 360,
    mobile: 390,
    mobileStack: 760,
    tablet: 768,
    navCollapse: 1024,
    desktop: 1280,
    desktopWide: 1440,
  },
} as const;

/** Alias de compatibilité exporté depuis @ros/ui (refonte Obsidian & Ambre). */
export const ROS_TOKENS_V04 = ROS_TOKENS;

export type BusinessStatusVariant = "success" | "pending" | "danger" | "info";
export type ActionVariant = "primary" | "accent" | "secondary" | "danger";
