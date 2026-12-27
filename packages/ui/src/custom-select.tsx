"use client";

import {
  Children,
  Fragment,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";

export interface ParsedSelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly group: string | null;
}

function extractTextContent(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractTextContent).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractTextContent(node.props.children);
  }
  return "";
}

/**
 * Extrait récursivement toutes les balises `<option>` et `<optgroup>` passées en enfants
 * afin de remplacer 100 % des `<select>` natifs sans casser aucun appelant existant.
 */
export function parseSelectOptionsFromChildren(
  children: ReactNode,
  currentGroup: string | null = null,
): ParsedSelectOption[] {
  const result: ParsedSelectOption[] = [];

  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;

    if (child.type === Fragment) {
      const fragProps = child.props as { children?: ReactNode };
      result.push(...parseSelectOptionsFromChildren(fragProps.children, currentGroup));
      return;
    }

    if (child.type === "optgroup") {
      const groupProps = child.props as { label?: string; children?: ReactNode };
      const groupLabel = typeof groupProps.label === "string" ? groupProps.label : null;
      result.push(...parseSelectOptionsFromChildren(groupProps.children, groupLabel));
      return;
    }

    if (child.type === "option") {
      const optEl = child as ReactElement<{
        value?: string | number;
        disabled?: boolean;
        children?: ReactNode;
      }>;
      const label = extractTextContent(optEl.props.children).trim();
      const rawValue =
        optEl.props.value !== undefined && optEl.props.value !== null
          ? String(optEl.props.value)
          : label;
      result.push({
        value: rawValue,
        label: label || rawValue,
        disabled: Boolean(optEl.props.disabled),
        group: currentGroup,
      });
    }
  });

  return result;
}

export interface FieldSelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  id: string;
  label: string;
  labelSize?: "xs" | "sm";
  hint?: string;
  error?: string;
  children: ReactNode;
}

interface PopoverCoords {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  openUpwards: boolean;
}

/**
 * Menu déroulant personnalisé Obsidian & Ambre (remplace le `<select>` natif navigateur).
 * - Popover flottant portalisé dans `document.body` (zéro découpage dans les tableaux ou cartes).
 * - Navigation clavier complète (Flèches, Home, End, Entrée, Espace, Échap, recherche première lettre).
 * - Compatible 100 % avec les appels `<FieldSelect value={...} onChange={(e) => ...}><option .../></FieldSelect>`.
 */
export function FieldSelect({
  id,
  label,
  labelSize = "xs",
  hint,
  error,
  className = "",
  children,
  value,
  defaultValue,
  onChange,
  disabled = false,
  required = false,
  name,
  "aria-label": ariaLabel,
}: FieldSelectProps) {
  const options = useMemo(() => parseSelectOptionsFromChildren(children), [children]);
  const isControlled = value !== undefined;
  const [internalValue, setInternalValue] = useState<string>(() => {
    if (defaultValue !== undefined && defaultValue !== null) return String(defaultValue);
    return options[0]?.value ?? "";
  });

  const currentValue = isControlled
    ? value !== null && value !== undefined
      ? String(value)
      : ""
    : internalValue;

  const selectedIndex = useMemo(
    () => options.findIndex((o) => o.value === currentValue),
    [options, currentValue],
  );
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : options[0] ?? null;

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(() => Math.max(0, selectedIndex));
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listboxRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();

  const updateCoords = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const spaceBelow = viewportH - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUpwards = spaceBelow < 220 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(140, Math.min(280, openUpwards ? spaceAbove : spaceBelow));
    const width = Math.min(Math.max(rect.width, 180), viewportW - 16);
    const left = Math.max(8, Math.min(rect.left, viewportW - width - 8));
    const top = openUpwards ? rect.top - 6 : rect.bottom + 6;
    setCoords({ top, left, width, maxHeight, openUpwards });
  }, []);

  const openMenu = useCallback(() => {
    if (disabled || options.length === 0) return;
    const initialIdx =
      selectedIndex >= 0 && !options[selectedIndex]?.disabled
        ? selectedIndex
        : options.findIndex((o) => !o.disabled);
    setActiveIndex(Math.max(0, initialIdx));
    updateCoords();
    setOpen(true);
  }, [disabled, options, selectedIndex, updateCoords]);

  const closeMenu = useCallback((returnFocus = false) => {
    setOpen(false);
    if (returnFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const commitValue = useCallback(
    (nextValue: string) => {
      if (!isControlled) {
        setInternalValue(nextValue);
      }
      if (onChange && nextValue !== currentValue) {
        const syntheticTarget = { value: nextValue, name: name ?? "" };
        const syntheticEvent = {
          target: syntheticTarget,
          currentTarget: syntheticTarget,
          type: "change",
          preventDefault() {},
          stopPropagation() {},
        } as unknown as ChangeEvent<HTMLSelectElement>;
        onChange(syntheticEvent);
      }
      closeMenu(true);
    },
    [isControlled, onChange, currentValue, name, closeMenu],
  );

  useEffect(() => {
    if (!open) return;

    function handlePointerDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (listboxRef.current?.contains(target)) return;
      closeMenu(false);
    }

    function handleReposition() {
      updateCoords();
    }

    function handleGlobalKey(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu(true);
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("resize", handleReposition);
    window.addEventListener("scroll", handleReposition, true);
    window.addEventListener("keydown", handleGlobalKey);

    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("scroll", handleReposition, true);
      window.removeEventListener("keydown", handleGlobalKey);
    };
  }, [open, closeMenu, updateCoords]);

  useEffect(() => {
    if (!open || !listboxRef.current) return;
    const activeEl = listboxRef.current.querySelector<HTMLElement>(
      `[data-ros-option-idx="${activeIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  const moveHighlight = useCallback(
    (delta: 1 | -1) => {
      if (options.length === 0) return;
      let idx = activeIndex;
      for (let i = 0; i < options.length; i += 1) {
        idx = (idx + delta + options.length) % options.length;
        if (!options[idx]?.disabled) {
          setActiveIndex(idx);
          return;
        }
      }
    },
    [options, activeIndex],
  );

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) {
        openMenu();
      } else {
        moveHighlight(1);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openMenu();
      } else {
        moveHighlight(-1);
      }
      return;
    }
    if (event.key === "Home" && open) {
      event.preventDefault();
      const first = options.findIndex((o) => !o.disabled);
      if (first >= 0) setActiveIndex(first);
      return;
    }
    if (event.key === "End" && open) {
      event.preventDefault();
      for (let i = options.length - 1; i >= 0; i -= 1) {
        if (!options[i]?.disabled) {
          setActiveIndex(i);
          break;
        }
      }
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!open) {
        openMenu();
      } else {
        const chosen = options[activeIndex];
        if (chosen && !chosen.disabled) {
          commitValue(chosen.value);
        }
      }
      return;
    }
    if (event.key === "Tab" && open) {
      closeMenu(false);
      return;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const char = event.key.toLowerCase();
      const start = open ? activeIndex + 1 : Math.max(0, selectedIndex) + 1;
      for (let offset = 0; offset < options.length; offset += 1) {
        const idx = (start + offset) % options.length;
        const opt = options[idx];
        if (opt && !opt.disabled && opt.label.toLowerCase().startsWith(char)) {
          if (open) {
            setActiveIndex(idx);
          } else {
            commitValue(opt.value);
          }
          break;
        }
      }
    }
  };

  const labelClass =
    labelSize === "sm"
      ? "text-sm font-semibold text-[var(--ros-ink)]"
      : "text-xs font-semibold text-[var(--ros-ink)]";

  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;

  const menuNode =
    open && coords && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={listboxRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel ?? label}
            className="ros-anim-popover ros-scrollbar fixed z-[90] overflow-y-auto rounded-[14px] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-1.5 shadow-[0_18px_40px_rgba(17,17,17,0.14)]"
            style={{
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
              ...(coords.openUpwards
                ? { bottom: `${window.innerHeight - coords.top}px` }
                : { top: `${coords.top}px` }),
            }}
          >
            {options.map((opt, idx) => {
              const prevGroup = idx > 0 ? options[idx - 1]?.group : null;
              const showGroupHeader = opt.group && opt.group !== prevGroup;
              const isSelected = opt.value === currentValue;
              const isActive = idx === activeIndex;

              return (
                <Fragment key={`${opt.group ?? ""}-${opt.value}-${idx}`}>
                  {showGroupHeader ? (
                    <div className="px-2.5 pt-2 pb-1 text-[10px] font-bold tracking-[0.08em] text-[var(--ros-text-muted)] uppercase">
                      {opt.group}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    role="option"
                    id={`${listboxId}-opt-${idx}`}
                    data-ros-option-idx={idx}
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    onMouseEnter={() => {
                      if (!opt.disabled) setActiveIndex(idx);
                    }}
                    onMouseDown={(e) => {
                      // Empêche le blur du trigger avant le commit
                      e.preventDefault();
                    }}
                    onClick={() => {
                      if (!opt.disabled) commitValue(opt.value);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-[9px] px-3 py-2 text-left text-sm transition-[background-color,color] duration-100 ${
                      opt.disabled
                        ? "cursor-not-allowed text-[var(--ros-text-muted)] opacity-45"
                        : isSelected
                          ? "bg-[var(--ros-brand-cream)] font-semibold text-[var(--ros-ink)]"
                          : isActive
                            ? "bg-[var(--ros-bg)] text-[var(--ros-ink)]"
                            : "text-[var(--ros-ink)] hover:bg-[var(--ros-bg)]"
                    }`}
                  >
                    <span className="break-words leading-snug">{opt.label}</span>
                    {isSelected ? (
                      <svg
                        viewBox="0 0 16 16"
                        fill="none"
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 text-[var(--ros-brand-primary)]"
                      >
                        <path
                          d="M3.5 8.5L6.5 11.5L12.5 4.75"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    ) : null}
                  </button>
                </Fragment>
              );
            })}
          </div>,
          document.body,
        )
      : null;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>

      {name ? <input type="hidden" name={name} value={currentValue} required={required} /> : null}

      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open ? `${listboxId}-opt-${activeIndex}` : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        aria-label={ariaLabel}
        data-ros-select="true"
        data-open={open ? "true" : "false"}
        onClick={() => {
          if (open) {
            closeMenu(false);
          } else {
            openMenu();
          }
        }}
        onKeyDown={handleTriggerKeyDown}
        className={`group flex min-h-[42px] w-full max-w-full items-center justify-between gap-2 rounded-[var(--ros-radius-control)] border bg-[var(--ros-surface)] px-3.5 py-2 text-left text-sm text-[var(--ros-ink)] shadow-[0_1px_2px_rgba(17,17,17,0.03)] transition-[border-color,box-shadow,background-color] duration-150 disabled:cursor-not-allowed disabled:bg-[var(--ros-bg)] disabled:text-[var(--ros-text-muted)] disabled:opacity-70 ${
          error
            ? "border-[var(--ros-danger)]"
            : open
              ? "border-[var(--ros-brand-primary)] ring-2 ring-[var(--ros-brand-primary)]/15"
              : "border-[var(--ros-border)] hover:border-[#C8C8D0]"
        } ${className}`.trim()}
      >
        <span className="truncate font-medium">
          {selectedOption ? selectedOption.label : "Sélectionner..."}
        </span>
        <svg
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 text-[var(--ros-text-muted)] transition-transform duration-150 group-hover:text-[var(--ros-ink)] ${
            open ? "rotate-180 text-[var(--ros-brand-primary)]" : ""
          }`}
        >
          <path
            d="M4 6L8 10L12 6"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {menuNode}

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
