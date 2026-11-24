import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import type { BusinessStatusVariant } from "./tokens";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
}

export function Card({ children, className = "", ...props }: CardProps) {
  return (
    <div
      className={`rounded-[17px] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-4 sm:p-6 shadow-[var(--ros-shadow-card)] ${className}`.trim()}
      {...props}
    >
      {children}
    </div>
  );
}

const STATUS_STYLES: Record<BusinessStatusVariant, string> = {
  success: "bg-[var(--ros-success-bg)] text-[var(--ros-success)] border-[#CBEAD9]",
  pending: "bg-[var(--ros-pending-bg)] text-[var(--ros-pending)] border-[#F4DFC1]",
  danger: "bg-[var(--ros-danger-bg)] text-[var(--ros-danger)] border-[#F5CED6]",
};

export interface StatusBadgeProps {
  variant: BusinessStatusVariant;
  children: ReactNode;
}

/**
 * Badge réservé exclusivement aux statuts métier (confirmé, en attente, erreur/annulé).
 * Ne jamais utiliser pour les étiquettes d'offre ou de démonstration (utiliser NeutralBadge).
 */
export function StatusBadge({ variant, children }: StatusBadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLES[variant]}`}
    >
      {children}
    </span>
  );
}

export interface NeutralBadgeProps {
  children: ReactNode;
}

/** Badge neutre violet clair V0.4 : offres, démonstration, métadonnées non-statut. */
export function NeutralBadge({ children }: NeutralBadgeProps) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ros-neutral-badge-border)] bg-[var(--ros-neutral-badge-bg)] px-2.5 py-0.5 text-xs font-medium text-[var(--ros-neutral-badge-text)]">
      {children}
    </span>
  );
}

export interface ActionButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "danger";
}

const BUTTON_VARIANTS: Record<NonNullable<ActionButtonProps["variant"]>, string> = {
  primary:
    "bg-[var(--ros-brand-primary)] text-white hover:bg-[var(--ros-brand-primary-hover)] border border-transparent",
  secondary:
    "bg-[var(--ros-surface)] text-[var(--ros-ink)] border border-[var(--ros-border)] hover:bg-[var(--ros-bg)]",
  danger: "bg-[var(--ros-danger)] text-white hover:opacity-90 border border-transparent",
};

export function ActionButton({
  variant = "primary",
  className = "",
  type = "button",
  ...props
}: ActionButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex min-h-[40px] items-center justify-center rounded-[11px] px-4 py-2 text-sm font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${BUTTON_VARIANTS[variant]} ${className}`.trim()}
      {...props}
    />
  );
}
