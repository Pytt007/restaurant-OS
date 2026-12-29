"use client";

import { BrandLogo } from "@/components/BrandLogo";
import { PreferenceControls } from "@/components/PreferencesProvider";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import { useI18n } from "@/lib/i18n";
import type { MenuDietaryTagDto, PublicDigitalMenuData } from "@ros/contracts";
import {
  Card,
  FieldInput,
  NeutralBadge,
  StatusBadge,
  getActionButtonClassName,
} from "@ros/ui";
import Link from "next/link";
import { useMemo, useState } from "react";

const DIETARY_LABELS: Record<MenuDietaryTagDto, { fr: string; en: string }> = {
  signature: { fr: "Signature du Chef", en: "Chef's Signature" },
  popular: { fr: "Incontournable", en: "Popular" },
  halal: { fr: "Halal", en: "Halal" },
  vegetarian: { fr: "Végétarien", en: "Vegetarian" },
  vegan: { fr: "Vegan", en: "Vegan" },
  gluten_free: { fr: "Sans gluten", en: "Gluten-free" },
  spicy: { fr: "Épicé", en: "Spicy" },
  seafood: { fr: "Produits de la mer", en: "Seafood" },
};

export function formatXofPrice(amountXof: number): string {
  if (amountXof <= 0) return "Offert";
  return `${amountXof.toLocaleString("fr-FR")} FCFA`;
}

export function PublicDigitalMenuView({
  data,
  tableLabel,
}: {
  data: PublicDigitalMenuData;
  tableLabel?: string | null;
}) {
  const { tr, isEn } = useI18n();
  const [search, setSearch] = useState("");
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("all");
  const [selectedTag, setSelectedTag] = useState<MenuDietaryTagDto | "all">("all");

  const availableTags = useMemo(() => {
    const found = new Set<MenuDietaryTagDto>();
    for (const cat of data.categories) {
      for (const item of cat.items) {
        for (const tag of item.dietaryTags) found.add(tag);
      }
    }
    return [...found];
  }, [data.categories]);

  const filteredCategories = useMemo(() => {
    const q = search.trim().toLowerCase();
    return data.categories
      .filter((cat) => selectedCategoryId === "all" || cat.id === selectedCategoryId)
      .map((cat) => {
        const items = cat.items.filter((item) => {
          if (selectedTag !== "all" && !item.dietaryTags.includes(selectedTag)) {
            return false;
          }
          if (!q) return true;
          const haystack = [
            item.nameFr,
            item.nameEn ?? "",
            item.descriptionFr ?? "",
            item.descriptionEn ?? "",
          ]
            .join(" ")
            .toLowerCase();
          return haystack.includes(q);
        });
        return { ...cat, items };
      })
      .filter((cat) => cat.items.length > 0);
  }, [data.categories, search, selectedCategoryId, selectedTag]);

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-6 px-4 py-5 sm:px-6 sm:py-8">
      {/* En-tête Obsidian & Ambre */}
      <header className="overflow-hidden rounded-[var(--ros-radius-card)] border border-white/10 bg-[#0F0F10] p-5 text-white shadow-sm sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
          <Link href="/" aria-label="DJI'DÈDI" className="inline-flex items-center">
            <BrandLogo variant="full" tone="light" height={22} />
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            {tableLabel ? (
              <span className="inline-flex items-center rounded-full border border-[#FF8604]/50 bg-[#FF8604]/15 px-3 py-1 text-xs font-semibold text-[#FFA33A]">
                {tr(`Table ${tableLabel}`, `Table ${tableLabel}`)}
              </span>
            ) : null}
            <PreferenceControls tone="dark" />
          </div>
        </div>

        <div className="mt-5 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3.5">
            <RestaurantAvatar
              name={data.restaurant.name}
              logoUrl={data.restaurant.logoUrl}
              size="lg"
            />
            <div>
              <p className="text-xs font-semibold tracking-wider text-[#FFA33A] uppercase">
                {tr("Carte & Menu Digital", "Digital Menu")}
              </p>
              <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-white sm:text-3xl">
                {data.restaurant.name}
              </h1>
              {data.restaurant.publicDescription ? (
                <p className="mt-1 max-w-2xl text-sm text-white/75">
                  {data.restaurant.publicDescription}
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2.5">
            <Link
              href={`/r/${encodeURIComponent(data.restaurant.slug)}`}
              className={getActionButtonClassName("primary")}
            >
              {tr("Réserver une table", "Book a table")}
            </Link>
          </div>
        </div>

        {data.restaurant.menuHighlightNote ? (
          <div className="mt-4 rounded-[var(--ros-radius-control)] border border-white/10 bg-white/5 px-3.5 py-2.5 text-xs text-white/85">
            {data.restaurant.menuHighlightNote}
          </div>
        ) : null}
      </header>

      {!data.restaurant.digitalMenuEnabled || data.categories.length === 0 ? (
        <Card className="p-6 sm:p-8">
          <h2 className="text-lg font-bold text-[var(--ros-ink)]">
            {tr("Carte en cours de mise à jour", "Menu currently being updated")}
          </h2>
          <p className="mt-1.5 text-sm text-[var(--ros-text-muted)]">
            {tr(
              "L'établissement met actuellement sa carte à jour. Vous pouvez dès maintenant réserver votre table en ligne.",
              "The restaurant is currently refreshing its digital menu. You can still book your table online right away.",
            )}
          </p>
          <div className="mt-5">
            <Link
              href={`/r/${encodeURIComponent(data.restaurant.slug)}`}
              className={getActionButtonClassName("primary")}
            >
              {tr("Réserver une table", "Book a table")}
            </Link>
          </div>
        </Card>
      ) : (
        <>
          {/* Barre de recherche & filtres rapides */}
          <Card className="p-4 sm:p-5">
            <div className="flex flex-col gap-3.5">
              <FieldInput
                id="public-menu-search"
                label={tr("Rechercher un plat, un ingrédient ou une boisson", "Search a dish, ingredient or drink")}
                placeholder={tr("Ex. bar braisé, attiéké, chocolat, bissap…", "E.g. sea bass, risotto, hibiscus…")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />

              {/* Onglets catégories */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedCategoryId("all")}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                    selectedCategoryId === "all"
                      ? "bg-[var(--ros-action-primary-bg)] text-[var(--ros-action-primary-text)]"
                      : "border border-[var(--ros-border)] bg-[var(--ros-bg)] text-[var(--ros-ink)] hover:border-[var(--ros-brand-primary)]"
                  }`}
                >
                  {tr("Toute la carte", "Full menu")}
                </button>
                {data.categories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategoryId(cat.id)}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                      selectedCategoryId === cat.id
                        ? "bg-[var(--ros-action-primary-bg)] text-[var(--ros-action-primary-text)]"
                        : "border border-[var(--ros-border)] bg-[var(--ros-bg)] text-[var(--ros-ink)] hover:border-[var(--ros-brand-primary)]"
                    }`}
                  >
                    {isEn && cat.nameEn ? cat.nameEn : cat.nameFr}
                  </button>
                ))}
              </div>

              {/* Filtres alimentaires */}
              {availableTags.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--ros-border)] pt-3">
                  <span className="mr-1 text-[11px] font-semibold tracking-wider text-[var(--ros-text-muted)] uppercase">
                    {tr("Préférences :", "Dietary:")}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedTag("all")}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                      selectedTag === "all"
                        ? "bg-[var(--ros-brand-primary)] text-white"
                        : "border border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-text-muted)]"
                    }`}
                  >
                    {tr("Tous", "All")}
                  </button>
                  {availableTags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setSelectedTag(selectedTag === tag ? "all" : tag)}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                        selectedTag === tag
                          ? "bg-[var(--ros-brand-primary)] text-white"
                          : "border border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-ink)]"
                      }`}
                    >
                      {isEn ? DIETARY_LABELS[tag].en : DIETARY_LABELS[tag].fr}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </Card>

          {/* Sections de la carte */}
          {filteredCategories.length === 0 ? (
            <Card className="p-6 text-center">
              <p className="text-sm font-medium text-[var(--ros-text-muted)]">
                {tr(
                  "Aucun plat ne correspond à votre filtre actuel.",
                  "No dish matches your current filter.",
                )}
              </p>
            </Card>
          ) : (
            <div className="flex flex-col gap-5">
              {filteredCategories.map((cat) => (
                <Card key={cat.id} className="p-5 sm:p-6">
                  <div className="border-b border-[var(--ros-border)] pb-3">
                    <h2 className="text-xl font-bold tracking-tight text-[var(--ros-ink)]">
                      {isEn && cat.nameEn ? cat.nameEn : cat.nameFr}
                    </h2>
                    {(isEn ? cat.descriptionEn || cat.descriptionFr : cat.descriptionFr) ? (
                      <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                        {isEn ? cat.descriptionEn || cat.descriptionFr : cat.descriptionFr}
                      </p>
                    ) : null}
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-3.5 md:grid-cols-2">
                    {cat.items.map((item) => {
                      const title = isEn && item.nameEn ? item.nameEn : item.nameFr;
                      const desc = isEn
                        ? item.descriptionEn || item.descriptionFr
                        : item.descriptionFr;
                      return (
                        <article
                          key={item.id}
                          className={`flex flex-col justify-between gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4 transition ${
                            !item.isAvailable ? "opacity-65" : ""
                          }`}
                        >
                          <div>
                            <div className="flex items-start justify-between gap-3">
                              <h3 className="text-base font-bold text-[var(--ros-ink)]">
                                {title}
                              </h3>
                              <span className="shrink-0 rounded-full bg-[var(--ros-surface)] px-3 py-1 text-sm font-bold text-[var(--ros-brand-primary)] shadow-2xs">
                                {formatXofPrice(item.priceXof)}
                              </span>
                            </div>

                            {desc ? (
                              <p className="mt-1.5 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                                {desc}
                              </p>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {item.dietaryTags.map((tag) => (
                                <NeutralBadge key={tag}>
                                  {isEn ? DIETARY_LABELS[tag].en : DIETARY_LABELS[tag].fr}
                                </NeutralBadge>
                              ))}
                            </div>
                            {!item.isAvailable ? (
                              <StatusBadge variant="danger">
                                {tr("Épuisé ce service", "Sold out today")}
                              </StatusBadge>
                            ) : null}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </>
      )}
    </main>
  );
}
