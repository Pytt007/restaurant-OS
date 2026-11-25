export const ROS_TOKENS_V04 = {
  brand: {
    primary: "#6647F0",
    primaryHover: "#5639DF",
    blue: "#0091FF",
    magenta: "#FF02F0",
    orange: "#FC6D2D",
    onPrimary: "#FFFFFF",
  },
  surface: {
    bg: "#F8F9FD",
    card: "#FFFFFF",
    ink: "#20213C",
    textMuted: "#62697F",
    border: "#EAEBF4",
  },
  status: {
    success: "#14794B",
    successBg: "#E7F7EF",
    successBorder: "#CBEAD9",
    pending: "#965000",
    pendingBg: "#FFF4E5",
    pendingBorder: "#F4DFC1",
    danger: "#A9354C",
    dangerBg: "#FDECEE",
    dangerBorder: "#F5CED6",
    onDanger: "#FFFFFF",
  },
  neutralBadge: {
    bg: "#F1EDFF",
    text: "#5E45BD",
    border: "#EAE3FF",
    activeBorder: "#DCD1FF",
  },
  radius: {
    card: "17px",
    control: "11px",
    panel: "12px",
    icon: "10px",
  },
  breakpointsPx: {
    mobileSmall: 360,
    mobile: 390,
    mobileStack: 700,
    tablet: 768,
    navCollapse: 1000,
    desktop: 1280,
    desktopWide: 1440,
  },
} as const;

export type BusinessStatusVariant = "success" | "pending" | "danger";
export type ActionVariant = "primary" | "secondary" | "danger";
