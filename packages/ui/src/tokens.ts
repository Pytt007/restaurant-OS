export const ROS_TOKENS_V04 = {
  brand: {
    primary: "#6647F0",
    primaryHover: "#5639DF",
    blue: "#0091FF",
    magenta: "#FF02F0",
    orange: "#FC6D2D",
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
    pending: "#965000",
    danger: "#A9354C",
  },
  radius: {
    card: "17px",
    control: "11px",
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
