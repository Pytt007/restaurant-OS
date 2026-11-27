import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

function BaseIcon({ className = "h-5 w-5", children, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`.trim()}
      {...props}
    >
      {children}
    </svg>
  );
}

export function ClocheIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M3 18h18M4 15a8 8 0 0 1 16 0H4ZM12 5V3M10 3h4" />
    </BaseIcon>
  );
}

export function ArrowCircleIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="m10 8 4 4-4 4M7 12h7" />
    </BaseIcon>
  );
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="m9 5 7 7-7 7" />
    </BaseIcon>
  );
}

export function CalendarCheckIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="3" y="5" width="18" height="16" rx="3" />
      <path d="M7 3v4M17 3v4M3 11h18m-14 5 3 3 6-5" />
    </BaseIcon>
  );
}

export function UsersGroupIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="9" cy="7" r="3" />
      <path d="M3 21v-3a6 6 0 0 1 12 0v3ZM16 4a3 3 0 0 1 0 6m3 11v-3a6 6 0 0 0-2-4" />
    </BaseIcon>
  );
}

export function GridIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="3" y="3" width="7" height="7" rx="2" />
      <rect x="14" y="3" width="7" height="7" rx="2" />
      <rect x="3" y="14" width="7" height="7" rx="2" />
      <rect x="14" y="14" width="7" height="7" rx="2" />
    </BaseIcon>
  );
}

export function ChartBarsIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4 3v18h17M9 16v-5m5 5V6m5 10v-7" />
    </BaseIcon>
  );
}

export function CupIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4 8h12v7a6 6 0 0 1-12 0V8Zm12 1h2a3 3 0 0 1 0 6h-2M3 22h15M7 4V2m5 2V2" />
    </BaseIcon>
  );
}

export function ForkKnifeIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4 3v5a3 3 0 0 0 6 0V3M7 3v18M19 3c-5 2-5 9 0 9V3Zm0 9v9" />
    </BaseIcon>
  );
}

export function HomeBuildingIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="m3 10 9-7 9 7v11H3V10Zm6 11v-8h6v8" />
    </BaseIcon>
  );
}

export function SparkStarIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="m12 3 3 6 6 3-6 3-3 6-3-6-6-3 6-3 3-6Z" />
    </BaseIcon>
  );
}

export function MenuBurgerIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4 6h16M4 12h16M4 18h16" />
    </BaseIcon>
  );
}
