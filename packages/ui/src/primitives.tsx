import type {
  AnchorHTMLAttributes,
  ButtonHTMLAttributes,
  HTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from "react";
import type { ActionVariant, BusinessStatusVariant } from "./tokens";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
}

export function Card({ children, className = "", ...props }: CardProps) {
  return (
    <div
      data-ros-card="true"
      className={`rounded-[var(--ros-radius-card)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-4 sm:p-6 shadow-[var(--ros-shadow-card)] ${className}`.trim()}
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

const ACTION_VARIANTS: Record<ActionVariant, string> = {
  primary:
    "bg-[var(--ros-brand-primary)] text-[var(--ros-on-primary)] hover:bg-[var(--ros-brand-primary-hover)] border border-transparent",
  secondary:
    "bg-[var(--ros-surface)] text-[var(--ros-ink)] border border-[var(--ros-border)] hover:bg-[var(--ros-bg)]",
  danger:
    "bg-[var(--ros-danger)] text-[var(--ros-on-danger)] hover:opacity-90 border border-transparent",
};

export function getActionButtonClassName(
  variant: ActionVariant = "primary",
  className = "",
): string {
  return `inline-flex min-h-[40px] items-center justify-center rounded-[var(--ros-radius-control)] px-4 py-2 text-sm font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${ACTION_VARIANTS[variant]} ${className}`.trim();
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
      <label htmlFor={id} className="text-sm font-medium text-[var(--ros-ink)]">
        {label}
      </label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className={`min-h-[42px] w-full rounded-[var(--ros-radius-control)] border bg-[var(--ros-surface)] px-3.5 py-2 text-sm text-[var(--ros-ink)] placeholder:text-[var(--ros-text-muted)] ${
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

/**
 * Champ `<select>` standardisé V0.4 — remplace les `<select>` codés en dur dans les pages.
 */
export function FieldSelect({
  id,
  label,
  labelSize = "sm",
  hint,
  error,
  className = "",
  children,
  ...props
}: FieldSelectProps) {
  const labelClass =
    labelSize === "xs"
      ? "text-xs font-medium text-[var(--ros-ink)]"
      : "text-sm font-medium text-[var(--ros-ink)]";
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <select
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className={`min-h-[42px] w-full max-w-full rounded-[var(--ros-radius-control)] border bg-[var(--ros-surface)] px-3 py-2 text-sm text-[var(--ros-ink)] ${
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
      className={`rounded-[var(--ros-radius-control)] border px-4 py-3 text-sm ${STATUS_STYLES[variant]}`}
    >
      {title ? <p className="font-semibold">{title}</p> : null}
      <div className={title ? "mt-1" : undefined}>{children}</div>
    </div>
  );
}

export interface PageHeaderProps {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}

/**
 * En-tête de page standardisé (utilisable sur tous les écrans `/app/*` y compris Lot 6).
 */
export function PageHeader({ eyebrow, title, description, actions }: PageHeaderProps) {
  return (
    <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        {eyebrow ? (
          <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
            {eyebrow}
          </p>
        ) : null}
        <h1 className="text-2xl font-semibold text-[var(--ros-ink)]">{title}</h1>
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
  detail?: string;
  badge?: ReactNode;
  className?: string;
}

/**
 * Carte indicateur (KPI) tokenisée V0.4 — prête pour les résumés (sièges, quotas, futur dashboard L06).
 */
export function StatCard({ label, value, detail, badge, className = "" }: StatCardProps) {
  return (
    <Card className={className}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-[var(--ros-text-muted)]">{label}</p>
        {badge ?? null}
      </div>
      <div className="mt-2 text-2xl font-semibold text-[var(--ros-ink)]">{value}</div>
      {detail ? <p className="mt-1 text-xs text-[var(--ros-text-muted)]">{detail}</p> : null}
    </Card>
  );
}

export interface DataTableProps {
  ariaLabel: string;
  minWidthClass?: string;
  className?: string;
  children: ReactNode;
}

/**
 * Conteneur de tableau responsive & accessible au clavier (`role="region" tabIndex={0}`).
 */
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
      className={`mt-4 overflow-x-auto ${className}`.trim()}
    >
      <table className={`w-full ${minWidthClass} border-collapse text-left text-sm`}>
        {children}
      </table>
    </div>
  );
}

export interface AppShellNavItem {
  readonly href: string;
  readonly label: string;
}

export interface AppShellProps {
  brandName?: string;
  brandBadge?: ReactNode;
  navItems: readonly AppShellNavItem[];
  activeHref: string;
  renderNavLink: (item: AppShellNavItem, isActive: boolean, className: string) => ReactNode;
  sidebarFooter?: ReactNode;
  children: ReactNode;
}

/**
 * AppShell consolidé V0.4 découplé du routeur Next.js :
 * - Sidebar fixe desktop (>= 1024px)
 * - Barre horizontale défilante sur tablette & mobile (< 1024px, 0 overflow à 360px)
 */
export function AppShell({
  brandName = "Restaurant OS",
  brandBadge,
  navItems,
  activeHref,
  renderNavLink,
  sidebarFooter,
  children,
}: AppShellProps) {
  return (
    <div className="min-h-screen bg-[var(--ros-bg)] lg:grid lg:grid-cols-[248px_1fr]">
      <aside className="border-b border-[var(--ros-border)] bg-[var(--ros-surface)] p-4 lg:flex lg:min-h-screen lg:flex-col lg:border-r lg:border-b-0">
        <div className="flex items-center justify-between gap-2 lg:flex-col lg:items-start">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[var(--ros-brand-primary)]" />
            <span className="text-base font-semibold text-[var(--ros-ink)]">{brandName}</span>
          </div>
          {brandBadge ?? null}
        </div>

        <nav
          aria-label="Navigation principale"
          className="mt-4 flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible"
        >
          {navItems.map((item) => {
            const isActive = activeHref === item.href;
            const linkClass = `whitespace-nowrap rounded-[var(--ros-radius-control)] px-3 py-2 text-sm font-medium transition-colors duration-150 ${
              isActive
                ? "bg-[var(--ros-neutral-badge-bg)] text-[var(--ros-neutral-badge-text)]"
                : "text-[var(--ros-text-muted)] hover:bg-[var(--ros-bg)] hover:text-[var(--ros-ink)]"
            }`;
            return renderNavLink(item, isActive, linkClass);
          })}
        </nav>

        {sidebarFooter ? (
          <div className="mt-4 border-t border-[var(--ros-border)] pt-4 lg:mt-auto">
            {sidebarFooter}
          </div>
        ) : null}
      </aside>

      <main className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-6 p-4 sm:p-6">
        {children}
      </main>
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

/**
 * Sélecteur d'onglets segmenté tokenisé V0.4 (ex. Jour/Semaine, Exploitation/Configuration).
 */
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
      className={`inline-flex max-w-full flex-wrap gap-1 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-1 ${className}`.trim()}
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
            className={`min-h-[36px] rounded-[var(--ros-radius-icon)] px-3 py-1.5 text-xs font-medium transition-colors duration-150 ${
              active
                ? "bg-[var(--ros-surface)] text-[var(--ros-ink)] shadow-[var(--ros-shadow-card)]"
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

/**
 * État vide standardisé V0.4 — garantit cohérence visuelle et accessibilité sur toutes les vues.
 */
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
  primary: "bg-[var(--ros-brand-primary)]",
  success: "bg-[var(--ros-success)]",
  pending: "bg-[var(--ros-pending)]",
  danger: "bg-[var(--ros-danger)]",
};

/**
 * Barre de progression tokenisée V0.4 (ex. taux d'occupation couverts / capacité réelle).
 */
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
        className={`h-full rounded-[var(--ros-radius-pill)] transition-all duration-150 ${PROGRESS_FILL[variant]}`}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}
