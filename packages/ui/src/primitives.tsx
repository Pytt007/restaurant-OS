import type {
  AnchorHTMLAttributes,
  ButtonHTMLAttributes,
  HTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from "react";
import { AnimatedCounter } from "./animated-counter";
import type { ActionVariant, BusinessStatusVariant } from "./tokens";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
}

export function Card({ children, className = "", ...props }: CardProps) {
  return (
    <div
      data-ros-card="true"
      className={`ros-anim-card min-w-0 rounded-[var(--ros-radius-card)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-4 shadow-[var(--ros-shadow-card)] sm:p-5 ${className}`.trim()}
      {...props}
    >
      {children}
    </div>
  );
}

const STATUS_STYLES: Record<BusinessStatusVariant, string> = {
  success:
    "bg-[var(--ros-success-bg)] text-[var(--ros-success)] border-[var(--ros-success-border)]",
  pending:
    "bg-[var(--ros-pending-bg)] text-[var(--ros-pending)] border-[var(--ros-pending-border)]",
  danger: "bg-[var(--ros-danger-bg)] text-[var(--ros-danger)] border-[var(--ros-danger-border)]",
  info: "bg-[var(--ros-info-bg)] text-[var(--ros-info)] border-[var(--ros-info-border)]",
};

export interface StatusBadgeProps {
  variant: BusinessStatusVariant;
  children: ReactNode;
}

/**
 * Badge réservé exclusivement aux statuts métier (confirmé, en attente, installé, erreur/annulé).
 * Ne jamais utiliser pour les étiquettes d'offre ou de métadonnées neutres (utiliser NeutralBadge).
 */
export function StatusBadge({ variant, children }: StatusBadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${STATUS_STYLES[variant]}`}
    >
      {children}
    </span>
  );
}

export interface NeutralBadgeProps {
  children: ReactNode;
  className?: string;
}

/** Badge neutre (offres, plan actif, métadonnées non-statut). */
export function NeutralBadge({ children, className = "" }: NeutralBadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border border-[var(--ros-neutral-badge-border)] bg-[var(--ros-neutral-badge-bg)] px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap text-[var(--ros-neutral-badge-text)] ${className}`.trim()}
    >
      {children}
    </span>
  );
}

const ACTION_VARIANTS: Record<ActionVariant, string> = {
  primary:
    "bg-[var(--ros-action-primary-bg)] text-[var(--ros-action-primary-text)] hover:bg-[var(--ros-action-primary-hover)] hover:shadow-[0_6px_16px_rgba(17,17,17,0.14)] border border-[#252525]",
  accent:
    "bg-[var(--ros-brand-accent)] text-[var(--ros-ink)] hover:bg-[var(--ros-brand-gold)] hover:shadow-[0_6px_18px_rgba(245,158,11,0.24)] border border-transparent",
  secondary:
    "bg-[var(--ros-surface)] text-[var(--ros-ink)] border border-[var(--ros-border)] hover:bg-[var(--ros-bg)] hover:border-[#D4D4D8]",
  danger:
    "bg-[var(--ros-danger)] text-[var(--ros-on-danger)] hover:opacity-92 hover:shadow-[0_6px_16px_rgba(169,53,76,0.2)] border border-transparent",
};

export function getActionButtonClassName(
  variant: ActionVariant = "primary",
  className = "",
): string {
  return `inline-flex min-h-[40px] items-center justify-center gap-2 rounded-[var(--ros-radius-control)] px-4 py-2 text-sm font-semibold transition-[background-color,border-color,color,box-shadow,transform,opacity] duration-150 motion-safe:hover:-translate-y-[1px] motion-safe:active:translate-y-0 motion-safe:active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0 disabled:active:scale-100 ${ACTION_VARIANTS[variant]} ${className}`.trim();
}

export interface ActionButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ActionVariant;
}

export function ActionButton({
  variant = "primary",
  className = "",
  type = "button",
  ...props
}: ActionButtonProps) {
  return (
    <button type={type} className={getActionButtonClassName(variant, className)} {...props} />
  );
}

export interface ActionLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  variant?: ActionVariant;
}

/**
 * Lien d'action stylé à l'identique de `ActionButton` (pour ancres externes ou internes).
 * Pour Next.js `<Link>`, réutiliser `getActionButtonClassName(variant)` afin de conserver
 * une source unique de style sans coupler `@ros/ui` à Next.js.
 */
export function ActionLink({ variant = "primary", className = "", ...props }: ActionLinkProps) {
  return <a className={getActionButtonClassName(variant, className)} {...props} />;
}

export interface FieldInputProps extends InputHTMLAttributes<HTMLInputElement> {
  id: string;
  label: string;
  hint?: string;
  error?: string;
}

export function FieldInput({ id, label, hint, error, className = "", ...props }: FieldInputProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-semibold text-[var(--ros-ink)]">
        {label}
      </label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className={`min-h-[42px] w-full rounded-[var(--ros-radius-control)] border bg-[var(--ros-surface)] px-3.5 py-2 text-sm text-[var(--ros-ink)] transition-[border-color,box-shadow,background-color] duration-150 placeholder:text-[var(--ros-text-muted)] hover:border-[#D4D4D8] ${
          error ? "border-[var(--ros-danger)]" : "border-[var(--ros-border)]"
        } ${className}`.trim()}
        {...props}
      />
      {hint && !error ? (
        <p id={`${id}-hint`} className="text-xs text-[var(--ros-text-muted)]">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-[var(--ros-danger)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface FieldSelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  id: string;
  label: string;
  labelSize?: "xs" | "sm";
  hint?: string;
  error?: string;
  children: ReactNode;
}

/** Champ `<select>` standardisé. */
export function FieldSelect({
  id,
  label,
  labelSize = "xs",
  hint,
  error,
  className = "",
  children,
  ...props
}: FieldSelectProps) {
  const labelClass =
    labelSize === "sm"
      ? "text-sm font-semibold text-[var(--ros-ink)]"
      : "text-xs font-semibold text-[var(--ros-ink)]";
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <select
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className={`min-h-[42px] w-full max-w-full rounded-[var(--ros-radius-control)] border bg-[var(--ros-surface)] px-3 py-2 text-sm text-[var(--ros-ink)] transition-[border-color,box-shadow,background-color] duration-150 hover:border-[#D4D4D8] ${
          error ? "border-[var(--ros-danger)]" : "border-[var(--ros-border)]"
        } ${className}`.trim()}
        {...props}
      >
        {children}
      </select>
      {hint && !error ? (
        <p id={`${id}-hint`} className="text-xs text-[var(--ros-text-muted)]">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-[var(--ros-danger)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface AlertBannerProps {
  variant: BusinessStatusVariant;
  title?: string;
  children: ReactNode;
}

export function AlertBanner({ variant, title, children }: AlertBannerProps) {
  return (
    <div
      role={variant === "danger" ? "alert" : "status"}
      className={`ros-anim-banner rounded-[var(--ros-radius-control)] border px-4 py-3 text-sm ${STATUS_STYLES[variant]}`}
    >
      {title ? <p className="font-semibold">{title}</p> : null}
      <div className={title ? "mt-1" : undefined}>{children}</div>
    </div>
  );
}

export interface LoadingSkeletonProps {
  className?: string;
}

/** Bloc squelette sobre (pulsation d'opacité douce, neutre sous prefers-reduced-motion). */
export function LoadingSkeleton({ className = "h-4 w-full" }: LoadingSkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={`ros-skeleton rounded-[var(--ros-radius-control)] ${className}`.trim()}
    />
  );
}

export interface PageHeaderProps {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}

/** En-tête de page standardisé sur tous les écrans `/app/*`. */
export function PageHeader({ eyebrow, title, description, actions }: PageHeaderProps) {
  return (
    <header className="ros-anim-header flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        {eyebrow ? (
          <p className="text-[11px] font-bold tracking-[0.12em] text-[var(--ros-brand-primary)] uppercase">
            {eyebrow}
          </p>
        ) : null}
        <h1 className="mt-0.5 text-2xl font-extrabold tracking-tight text-[var(--ros-ink)] sm:text-[26px]">
          {title}
        </h1>
        {description ? (
          <p className="mt-1 text-sm text-[var(--ros-text-muted)]">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export interface StatCardProps {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  badge?: ReactNode;
  icon?: ReactNode;
  sparkline?: ReactNode;
  tone?: "light" | "dark";
  sensitive?: boolean;
  className?: string;
}

/**
 * Carte indicateur (KPI) tokenisée — supporte la variante sombre contrastée (1re carte du dashboard),
 * icône d'en-tête, compteur statistique fluide et courbe sparkline SVG calculée sur données réelles.
 */
export function StatCard({
  label,
  value,
  detail,
  badge,
  icon,
  sparkline,
  tone = "light",
  sensitive = false,
  className = "",
}: StatCardProps) {
  const isDark = tone === "dark";
  const renderedValue =
    typeof value === "number" && Number.isFinite(value) ? (
      <AnimatedCounter value={value} />
    ) : (
      value
    );

  return (
    <div
      data-ros-card="true"
      data-ros-stat="true"
      data-ros-tone={tone}
      className={`ros-anim-card relative min-w-0 rounded-[var(--ros-radius-card)] border p-3.5 shadow-[var(--ros-shadow-card)] sm:p-5 ${
        isDark
          ? "border-[#31312E] bg-gradient-to-br from-[#1C1C1B] to-[#242321] text-white"
          : "border-[var(--ros-border)] bg-gradient-to-br from-[#FAFAFB] to-[#FFFFFF] text-[var(--ros-ink)]"
      } ${className}`.trim()}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
        {icon ? (
          <span
            className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--ros-radius-icon)] sm:h-8 sm:w-8 ${
              isDark
                ? "bg-[#F59E0B]/15 text-[var(--ros-brand-gold)]"
                : "bg-[var(--ros-brand-cream)] text-[var(--ros-brand-primary)]"
            }`}
          >
            {icon}
          </span>
        ) : (
          <p
            className={`min-w-0 break-words text-xs font-semibold ${
              isDark ? "text-[#B8B8B9]" : "text-[var(--ros-text-muted)]"
            }`}
          >
            {label}
          </p>
        )}
        {badge ? <div className="max-w-full shrink-0">{badge}</div> : null}
      </div>

      {icon ? (
        <p
          className={`mt-2.5 break-words text-[11px] font-medium sm:mt-3 sm:text-xs ${
            isDark ? "text-[#B8B8B9]" : "text-[var(--ros-text-muted)]"
          }`}
        >
          {label}
        </p>
      ) : null}

      <div
        className={`relative z-[1] mt-1 break-words text-2xl font-extrabold tracking-tight tabular-nums sm:mt-1.5 sm:text-3xl ${
          isDark ? "text-white" : "text-[var(--ros-ink)]"
        } ${sensitive ? "ros-sensitive" : ""}`.trim()}
      >
        {renderedValue}
      </div>

      {detail ? (
        <p
          className={`relative z-[1] mt-1.5 break-words text-[11px] leading-snug sm:mt-2 sm:text-xs ${
            isDark ? "text-[#B8B8B9]" : "text-[var(--ros-text-muted)]"
          }`}
        >
          {detail}
        </p>
      ) : null}

      {sparkline ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-14 right-4 hidden opacity-90 sm:block"
        >
          {sparkline}
        </div>
      ) : null}
    </div>
  );
}

export interface DataTableProps {
  ariaLabel: string;
  minWidthClass?: string;
  className?: string;
  children: ReactNode;
}

/** Conteneur de tableau responsive & accessible au clavier (`role="region" tabIndex={0}`). */
export function DataTable({
  ariaLabel,
  minWidthClass = "min-w-[540px]",
  className = "",
  children,
}: DataTableProps) {
  return (
    <div
      role="region"
      tabIndex={0}
      aria-label={ariaLabel}
      data-ros-table="true"
      className={`ros-anim-table mt-4 max-w-full overflow-x-auto rounded-[var(--ros-radius-panel)] border border-[var(--ros-border)] ${className}`.trim()}
    >
      <table className={`w-full ${minWidthClass} border-collapse text-left text-sm`}>
        {children}
      </table>
    </div>
  );
}

export interface SegmentedTabOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
}

export interface SegmentedTabsProps<T extends string = string> {
  ariaLabel: string;
  options: readonly SegmentedTabOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

/** Sélecteur d'onglets segmenté (pilule sombre active inspirée du dashboard de référence). */
export function SegmentedTabs<T extends string = string>({
  ariaLabel,
  options,
  value,
  onChange,
  className = "",
}: SegmentedTabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`inline-flex max-w-full flex-nowrap items-center gap-1 rounded-full border border-[var(--ros-border)] bg-[var(--ros-bg)] p-1 ${className}`.trim()}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(option.value)}
            className={`min-h-[34px] whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs font-semibold transition-[background-color,color,box-shadow,transform] duration-150 motion-safe:active:scale-[0.98] ${
              active
                ? "bg-[var(--ros-action-primary-bg)] text-white shadow-xs"
                : "text-[var(--ros-text-muted)] hover:text-[var(--ros-ink)]"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export interface EmptyStateProps {
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
}

/** État vide standardisé. */
export function EmptyState({ title, description, action, className = "" }: EmptyStateProps) {
  return (
    <div
      className={`flex flex-col items-start gap-2 rounded-[var(--ros-radius-control)] border border-dashed border-[var(--ros-border)] bg-[var(--ros-bg)] p-5 ${className}`.trim()}
    >
      <p className="text-sm font-semibold text-[var(--ros-ink)]">{title}</p>
      <p className="text-xs text-[var(--ros-text-muted)]">{description}</p>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export interface ProgressBarProps {
  valuePercent: number;
  ariaLabel: string;
  variant?: "primary" | "success" | "pending" | "danger";
  className?: string;
}

const PROGRESS_FILL: Record<NonNullable<ProgressBarProps["variant"]>, string> = {
  primary: "bg-[var(--ros-brand-accent)]",
  success: "bg-[var(--ros-success)]",
  pending: "bg-[var(--ros-pending)]",
  danger: "bg-[var(--ros-danger)]",
};

/** Barre de progression tokenisée (ex. taux d'occupation couverts / capacité réelle). */
export function ProgressBar({
  valuePercent,
  ariaLabel,
  variant = "primary",
  className = "",
}: ProgressBarProps) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(valuePercent) ? valuePercent : 0));
  return (
    <div
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuenow={Math.round(clamped)}
      aria-valuemin={0}
      aria-valuemax={100}
      className={`h-2.5 w-full overflow-hidden rounded-[var(--ros-radius-pill)] bg-[var(--ros-bg)] ${className}`.trim()}
    >
      <div
        className={`ros-anim-progress h-full rounded-[var(--ros-radius-pill)] transition-[width,background-color] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${PROGRESS_FILL[variant]}`}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}
