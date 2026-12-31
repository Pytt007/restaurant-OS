"use client";

import { BrandLogo } from "@/components/BrandLogo";
import { PreferenceControls } from "@/components/PreferencesProvider";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import { useI18n } from "@/lib/i18n";
import type { MenuDietaryTagDto, PublicDigitalMenuData } from "@ros/contracts";
import { Card, getActionButtonClassName } from "@ros/ui";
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

function ChalkCategoryMedallion() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 120 76"
      fill="none"
      className="pointer-events-none absolute top-1/2 left-1/2 h-16 w-28 -translate-x-1/2 -translate-y-1/2 text-white opacity-[0.11] sm:h-20 sm:w-32"
    >
      <ellipse
        cx="60"
        cy="38"
        rx="44"
        ry="29"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeDasharray="4 3"
      />
      <ellipse
        cx="60"
        cy="38"
        rx="38"
        ry="23"
        stroke="currentColor"
        strokeWidth="1"
      />
      <path
        d="M20 38h-9M109 38h-9M54 11l6-5 6 5M54 65l6 5 6-5"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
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
  const [showSearch, setShowSearch] = useState(false);
  const [showDietaryBar, setShowDietaryBar] = useState(false);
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

  const hasActiveFilter =
    selectedCategoryId !== "all" || selectedTag !== "all" || search.trim().length > 0;

  function resetAllFilters() {
    setSelectedCategoryId("all");
    setSelectedTag("all");
    setSearch("");
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-5 px-4 py-5 sm:px-6 sm:py-8">
      {/* En-tête Obsidian & Ambre conservé à l'identique */}
      <header className="overflow-hidden rounded-[var(--ros-radius-card)] border border-white/10 bg-[#0F0F10] p-5 text-white shadow-sm sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
          <Link href="/" aria-label="DJI'" className="inline-flex items-center">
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
        /* Corps style Ardoise Gastronomique (ultra-léger 4G, zéro image externe) */
        <section
          aria-label={tr("Carte de l'établissement", "Restaurant menu")}
          className="relative overflow-hidden rounded-[var(--ros-radius-card)] border border-white/12 px-5 py-7 text-[#F5F5F4] shadow-[0_20px_48px_rgba(0,0,0,0.28)] ring-1 ring-white/[0.05] ring-inset sm:px-10 sm:py-10"
          style={{
            backgroundColor: "#141518",
            backgroundImage:
              "radial-gradient(ellipse at 18% 12%, rgba(255,255,255,0.055) 0%, transparent 52%), radial-gradient(ellipse at 84% 82%, rgba(255,255,255,0.04) 0%, transparent 55%), linear-gradient(180deg, #18191D 0%, #121316 100%)",
          }}
        >
          {/* Barre supérieure compacte de l'ardoise : onglets sections + boutons ronds blancs */}
          <div className="mx-auto flex max-w-3xl flex-col gap-3 border-b border-white/10 pb-5">
            <div className="flex items-center justify-between gap-3">
              {/* Navigation rapide par section */}
              <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5 whitespace-nowrap">
                <button
                  type="button"
                  onClick={() => setSelectedCategoryId("all")}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                    selectedCategoryId === "all"
                      ? "bg-white text-[#141518] shadow-xs"
                      : "border border-white/15 bg-white/[0.04] text-white/80 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  {tr("Toute la carte", "Full menu")}
                </button>
                {data.categories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategoryId(cat.id)}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                      selectedCategoryId === cat.id
                        ? "bg-white text-[#141518] shadow-xs"
                        : "border border-white/15 bg-white/[0.04] text-white/80 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    {isEn && cat.nameEn ? cat.nameEn : cat.nameFr}
                  </button>
                ))}
              </div>

              {/* Boutons icônes circulaires blancs (inspirés de l'ardoise tablette) */}
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowSearch((prev) => !prev)}
                  aria-label={tr("Rechercher un plat", "Search a dish")}
                  title={tr("Rechercher un plat", "Search a dish")}
                  className={`inline-flex h-9 w-9 items-center justify-center rounded-full transition ${
                    showSearch || search.trim().length > 0
                      ? "bg-[#FF8604] text-[#0F0F10]"
                      : "bg-white text-[#141518] hover:bg-white/90"
                  }`}
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-4 w-4"
                  >
                    <circle cx="11" cy="11" r="7" />
                    <path d="m20 20-3.5-3.5" />
                  </svg>
                </button>

                {availableTags.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setShowDietaryBar((prev) => !prev)}
                    aria-label={tr("Préférences & favoris", "Dietary preferences")}
                    title={tr("Préférences & favoris", "Dietary preferences")}
                    className={`relative inline-flex h-9 w-9 items-center justify-center rounded-full transition ${
                      showDietaryBar || selectedTag !== "all"
                        ? "bg-[#FF8604] text-[#0F0F10]"
                        : "bg-white text-[#141518] hover:bg-white/90"
                    }`}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      className="h-4 w-4"
                    >
                      <path d="M12 20.5s-7.2-4.4-9.2-8.7C1.4 8.7 3.3 5 6.9 5c2 0 3.6 1 5.1 2.7C13.5 6 15.1 5 17.1 5c3.6 0 5.5 3.7 4.1 6.8-2 4.3-9.2 8.7-9.2 8.7Z" />
                    </svg>
                  </button>
                ) : null}

                {hasActiveFilter ? (
                  <button
                    type="button"
                    onClick={resetAllFilters}
                    aria-label={tr("Réinitialiser les filtres", "Reset filters")}
                    title={tr("Tout afficher", "Show all")}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white text-[#141518] transition hover:bg-white/90"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="h-4 w-4"
                    >
                      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                      <path d="M3 3v5h5" />
                    </svg>
                  </button>
                ) : null}
              </div>
            </div>

            {/* Champ de recherche discret sur ardoise (dépliable) */}
            {showSearch || search.trim().length > 0 ? (
              <div className="pt-1">
                <input
                  id="public-menu-search"
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={tr(
                    "Rechercher un plat, un ingrédient ou une boisson…",
                    "Search a dish, ingredient or drink…",
                  )}
                  className="w-full rounded-xl border border-white/15 bg-white/[0.06] px-3.5 py-2 text-sm text-white placeholder:text-white/45 focus:border-[#FFA33A] focus:outline-none"
                />
              </div>
            ) : null}

            {/* Filtres préférences alimentaires sur ardoise (dépliables) */}
            {(showDietaryBar || selectedTag !== "all") && availableTags.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => setSelectedTag("all")}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                    selectedTag === "all"
                      ? "bg-[#FFA33A] text-[#0F0F10]"
                      : "border border-white/15 bg-white/[0.04] text-white/75 hover:text-white"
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
                        ? "bg-[#FFA33A] text-[#0F0F10]"
                        : "border border-white/15 bg-white/[0.04] text-white/80 hover:text-white"
                    }`}
                  >
                    {isEn ? DIETARY_LABELS[tag].en : DIETARY_LABELS[tag].fr}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {/* Contenu de la carte — sections centrées & lignes éditoriales alignées */}
          {filteredCategories.length === 0 ? (
            <div className="mx-auto max-w-md py-14 text-center">
              <p className="text-sm font-medium text-white/70">
                {tr(
                  "Aucun plat ne correspond à votre filtre actuel.",
                  "No dish matches your current filter.",
                )}
              </p>
              <button
                type="button"
                onClick={resetAllFilters}
                className="mt-4 rounded-full border border-white/20 bg-white/10 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-white/15"
              >
                {tr("Afficher toute la carte", "Show full menu")}
              </button>
            </div>
          ) : (
            <div className="mx-auto mt-8 flex max-w-3xl flex-col gap-12 sm:mt-10 sm:gap-14">
              {filteredCategories.map((cat) => {
                const catTitle = isEn && cat.nameEn ? cat.nameEn : cat.nameFr;
                const catSubtitle = isEn
                  ? cat.descriptionEn || cat.descriptionFr
                  : cat.descriptionFr;

                return (
                  <div key={cat.id} className="flex flex-col">
                    {/* Titre de catégorie centré avec médaillon craie en filigrane */}
                    <div className="relative flex flex-col items-center py-3 text-center">
                      <ChalkCategoryMedallion />
                      <h2 className="relative text-2xl font-extrabold tracking-tight text-white sm:text-[30px]">
                        {catTitle}
                      </h2>
                      {catSubtitle ? (
                        <p className="relative mt-1 max-w-md text-xs text-white/60">
                          {catSubtitle}
                        </p>
                      ) : null}
                    </div>

                    {/* Liste des plats — style carte ardoise (nom MAJUSCULE + composition à gauche, prix aligné à droite) */}
                    <div className="mt-4 divide-y divide-white/[0.07]">
                      {cat.items.map((item) => {
                        const title = isEn && item.nameEn ? item.nameEn : item.nameFr;
                        const desc = isEn
                          ? item.descriptionEn || item.descriptionFr
                          : item.descriptionFr;
                        const mainPriceDigits =
                          item.priceXof > 0 ? item.priceXof.toLocaleString("fr-FR") : null;

                        return (
                          <article
                            key={item.id}
                            className={`flex items-baseline justify-between gap-4 py-4 first:pt-2 last:pb-1 sm:gap-8 ${
                              !item.isAvailable ? "opacity-55" : ""
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <h3
                                  className={`text-[13.5px] font-extrabold tracking-[0.045em] text-white uppercase sm:text-[15px] ${
                                    !item.isAvailable ? "line-through" : ""
                                  }`}
                                >
                                  {title}
                                </h3>

                                {item.dietaryTags.includes("signature") ? (
                                  <span className="text-[10px] font-bold tracking-wider text-[#FFA33A] uppercase">
                                    ★ {tr("Signature", "Signature")}
                                  </span>
                                ) : null}

                                {item.dietaryTags
                                  .filter((t) => t !== "signature")
                                  .map((tag) => (
                                    <span
                                      key={tag}
                                      className="rounded border border-white/14 bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-white/65"
                                    >
                                      {isEn ? DIETARY_LABELS[tag].en : DIETARY_LABELS[tag].fr}
                                    </span>
                                  ))}

                                {!item.isAvailable ? (
                                  <span className="rounded bg-red-500/20 px-2 py-0.5 text-[10px] font-bold tracking-wide text-red-300 uppercase">
                                    {tr("Épuisé", "Sold out")}
                                  </span>
                                ) : null}
                              </div>

                              {desc ? (
                                <p className="mt-1 max-w-xl text-xs leading-relaxed text-white/72 sm:text-[13.5px]">
                                  {desc}
                                </p>
                              ) : null}
                            </div>

                            {/* Colonne prix alignée à droite avec exposant FCFA */}
                            <div className="shrink-0 text-right whitespace-nowrap tabular-nums">
                              {mainPriceDigits ? (
                                <span className="inline-flex items-start font-extrabold text-white">
                                  <span className="text-[15px] tracking-tight sm:text-[17px]">
                                    {mainPriceDigits}
                                  </span>
                                  <sup className="top-0.5 ml-1 text-[9.5px] font-bold tracking-wider text-[#FFA33A] uppercase">
                                    FCFA
                                  </sup>
                                </span>
                              ) : (
                                <span className="text-xs font-bold text-[#FFA33A] uppercase">
                                  {tr("Offert", "Included")}
                                </span>
                              )}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </main>
  );
}
