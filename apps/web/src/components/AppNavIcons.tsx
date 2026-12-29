import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

function Icon({ className = "h-4 w-4", children, ...props }: IconProps) {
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

export function NavIcon({ name, className }: { name: string; className?: string }) {
  switch (name) {
    case "grid":
      return (
        <Icon className={className}>
          <rect x="3" y="3" width="7" height="7" rx="2" />
          <rect x="14" y="3" width="7" height="7" rx="2" />
          <rect x="3" y="14" width="7" height="7" rx="2" />
          <rect x="14" y="14" width="7" height="7" rx="2" />
        </Icon>
      );
    case "calendar":
      return (
        <Icon className={className}>
          <rect x="3" y="5" width="18" height="16" rx="3" />
          <path d="M7 3v4M17 3v4M3 11h18m-14 5 3 3 6-5" />
        </Icon>
      );
    case "list":
      return (
        <Icon className={className}>
          <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
        </Icon>
      );
    case "bell":
      return (
        <Icon className={className}>
          <path d="M6 9a6 6 0 0 1 12 0v6l3 3H3l3-3V9Zm4 12h4" />
        </Icon>
      );
    case "chat":
      return (
        <Icon className={className}>
          <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.7 8.7 0 0 1-3.8-.9L3 21l1.9-5A8.3 8.3 0 0 1 3 11.5a8.5 8.5 0 0 1 18 0Z" />
          <path d="M8 11.5h.01M12 11.5h.01M16 11.5h.01" />
        </Icon>
      );
    case "table":
      return (
        <Icon className={className}>
          <rect x="4" y="5" width="16" height="10" rx="2" />
          <path d="M6 15v6m12-6v6M2 9h2m16 0h2M9 2v3m6-3V2" />
        </Icon>
      );
    case "clock":
      return (
        <Icon className={className}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </Icon>
      );
    case "users":
      return (
        <Icon className={className}>
          <circle cx="9" cy="7" r="3" />
          <path d="M3 21v-3a6 6 0 0 1 12 0v3ZM16 4a3 3 0 0 1 0 6m3 11v-3a6 6 0 0 0-2-4" />
        </Icon>
      );
    case "chart":
      return (
        <Icon className={className}>
          <path d="M4 3v18h17M9 16v-5m5 5V6m5 10v-7" />
        </Icon>
      );
    case "shield":
      return (
        <Icon className={className}>
          <path d="M12 3 4 7v6c0 5 3.5 7.5 8 8 4.5-.5 8-3 8-8V7l-8-4Z" />
          <path d="m9 12 2 2 4-4" />
        </Icon>
      );
    case "team":
      return (
        <Icon className={className}>
          <circle cx="12" cy="7" r="3" />
          <path d="M5 21v-2a5 5 0 0 1 14 0v2" />
        </Icon>
      );
    case "key":
      return (
        <Icon className={className}>
          <circle cx="8" cy="15" r="4" />
          <path d="m11 12 9-9m-4 4 2 2m-1-5 2 2" />
        </Icon>
      );
    case "crown":
      return (
        <Icon className={className}>
          <path d="m3 6 5 4 4-7 4 7 5-4-3 13H6L3 6Zm3 16h12" />
        </Icon>
      );
    case "upload":
      return (
        <Icon className={className}>
          <path d="M12 15V3m-5 5 5-5 5 5M4 15v6h16v-6" />
        </Icon>
      );
    case "download":
      return (
        <Icon className={className}>
          <path d="M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6" />
        </Icon>
      );
    case "transfer":
      return (
        <Icon className={className}>
          <path d="M4 8h16m-4-4 4 4-4 4M20 16H4m4-4-4 4 4 4" />
        </Icon>
      );
    case "settings":
      return (
        <Icon className={className}>
          <path d="m9 3-1 3-3 1-2 3 2 3v4l4 2 3 2 3-2 4-2v-4l2-3-2-3-3-1-1-3Z" />
          <circle cx="12" cy="12" r="3" />
        </Icon>
      );
    case "plus":
      return (
        <Icon className={className}>
          <path d="M12 5v14M5 12h14" />
        </Icon>
      );
    case "finance":
      return (
        <Icon className={className}>
          <rect x="2" y="5" width="20" height="14" rx="2" />
          <path d="M2 10h20M7 15h4" />
        </Icon>
      );
    case "search":
      return (
        <Icon className={className}>
          <circle cx="10" cy="10" r="6" />
          <path d="m15 15 6 6" />
        </Icon>
      );
    case "chevron":
      return (
        <Icon className={className}>
          <path d="m7 10 5 5 5-5" />
        </Icon>
      );
    case "arrow":
      return (
        <Icon className={className}>
          <path d="M4 12h16m-6-6 6 6-6 6" />
        </Icon>
      );
    case "bolt":
      return (
        <Icon className={className}>
          <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />
        </Icon>
      );
    case "menu":
      return (
        <Icon className={className}>
          <path d="M4 4h7v16H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm9 0h7a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-7V4Zm-6 4h3m-3 4h3m7-4h3m-3 4h3" />
        </Icon>
      );
    case "ticket":
      return (
        <Icon className={className}>
          <path d="M3 9V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3a2 2 0 0 0 0 6v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-6Z" />
          <path d="M13 6v2m0 3v2m0 3v2" />
        </Icon>
      );
    case "megaphone":
      return (
        <Icon className={className}>
          <path d="m3 11 15-6v14L3 13v-2Zm0 2v5a2 2 0 0 0 2 2h2l-1-6" />
          <path d="M21 9.5a3.5 3.5 0 0 1 0 5" />
        </Icon>
      );
    case "sun":
      return (
        <Icon className={className}>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </Icon>
      );
    case "star":
      return (
        <Icon className={className}>
          <path d="m12 2.5 2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9L12 2.5Z" />
        </Icon>
      );
    case "building":
      return (
        <Icon className={className}>
          <path d="M3 21h18M5 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M15 9h2a2 2 0 0 1 2 2v10M9 7h2M9 11h2M9 15h2" />
        </Icon>
      );
    default:
      return (
        <Icon className={className}>
          <circle cx="12" cy="12" r="4" />
        </Icon>
      );
  }
}
