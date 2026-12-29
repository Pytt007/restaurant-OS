"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { LocalQrCodeBadge } from "@/components/LocalQrCodeBadge";
import { formatXofPrice } from "@/components/PublicDigitalMenuView";
import { useMeSession } from "@/hooks/useMeSession";
import { useI18n } from "@/lib/i18n";
import type {
  MenuDietaryTagDto,
  StaffDigitalMenuOverviewData,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  FieldInput,
  FieldSelect,
  LoadingSkeleton,
  NeutralBadge,
  PageHeader,
  StatusBadge,
  getActionButtonClassName,
} from "@ros/ui";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

const ALL_DIETARY_TAGS: Array<{
  code: MenuDietaryTagDto;
  fr: string;
  en: string;
}> = [
  { code: "signature", fr: "Signature", en: "Signature" },
  { code: "popular", fr: "Incontournable", en: "Popular" },
  { code: "halal", fr: "Halal", en: "Halal" },
  { code: "vegetarian", fr: "Végétarien", en: "Vegetarian" },
  { code: "vegan", fr: "Vegan", en: "Vegan" },
  { code: "gluten_free", fr: "Sans gluten", en: "Gluten-free" },
  { code: "spicy", fr: "Épicé", en: "Spicy" },
  { code: "seafood", fr: "Fruits de mer", en: "Seafood" },
];

export default function StaffDigitalMenuPage() {
  const { me, loading: meLoading } = useMeSession();
  const { tr, isEn } = useI18n();
  const restaurantId = me?.activeRestaurantId ?? null;

  const [data, setData] = useState<StaffDigitalMenuOverviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "danger";
    message: string;
  } | null>(null);

  // Réglages généraux
  const [digitalMenuEnabled, setDigitalMenuEnabled] = useState(true);
  const [preorderEnabled, setPreorderEnabled] = useState(true);
  const [menuHighlightNote, setMenuHighlightNote] = useState("");

  // Générateur QR par table
  const [selectedQrTableLabel, setSelectedQrTableLabel] = useState<string>("");

  // Formulaire catégorie
  const [catNameFr, setCatNameFr] = useState("");
  const [catNameEn, setCatNameEn] = useState("");
  const [catDescFr, setCatDescFr] = useState("");

  // Formulaire plat / boisson
  const [itemCategoryId, setItemCategoryId] = useState("");
  const [itemNameFr, setItemNameFr] = useState("");
  const [itemNameEn, setItemNameEn] = useState("");
  const [itemDescFr, setItemDescFr] = useState("");
  const [itemPriceXof, setItemPriceXof] = useState("8500");
  const [itemTags, setItemTags] = useState<MenuDietaryTagDto[]>([]);

  const loadOverview = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/menu`, {
        cache: "no-store",
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: StaffDigitalMenuOverviewData;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Impossible de charger la carte digitale.");
      }
      setData(json.data);
      setDigitalMenuEnabled(json.data.restaurant.digitalMenuEnabled);
      setPreorderEnabled(json.data.restaurant.preorderEnabled);
      setMenuHighlightNote(json.data.restaurant.menuHighlightNote ?? "");
      if (json.data.categories.length > 0) {
        setItemCategoryId((curr) => curr || json.data!.categories[0]!.id);
      }
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur de chargement.",
      });
    } finally {
      setLoading(false);
    }
  }, [restaurantId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const qrTargetUrl = useMemo(() => {
    const base = data?.restaurant.publicMenuUrl ?? "";
    if (!base) return "";
    if (!selectedQrTableLabel) return base;
    return `${base}?table=${encodeURIComponent(selectedQrTableLabel)}`;
  }, [data?.restaurant.publicMenuUrl, selectedQrTableLabel]);

  const totalItemsCount = useMemo(
    () => (data ? data.categories.reduce((acc, c) => acc + c.items.length, 0) : 0),
    [data],
  );
  const soldOutCount = useMemo(
    () =>
      data
        ? data.categories.reduce(
            (acc, c) => acc + c.items.filter((i) => !i.isAvailable).length,
            0,
          )
        : 0,
    [data],
  );

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/menu`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          digitalMenuEnabled,
          preorderEnabled,
          menuHighlightNote: menuHighlightNote.trim() || null,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: StaffDigitalMenuOverviewData;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Échec de l'enregistrement.");
      }
      setData(json.data);
      setFeedback({
        type: "success",
        message: tr(
          "Réglages de la carte digitale et de la pré-commande enregistrés.",
          "Digital menu & pre-order settings saved.",
        ),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur d'enregistrement.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleSeedStarterMenu() {
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/menu/seed`, {
        method: "POST",
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: StaffDigitalMenuOverviewData;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Impossible d'initialiser la carte.");
      }
      setData(json.data);
      if (json.data.categories[0]) {
        setItemCategoryId(json.data.categories[0].id);
      }
      setFeedback({
        type: "success",
        message: tr(
          "Carte de démonstration créée en 1 clic et synchronisée avec l'Agent IA WhatsApp !",
          "Starter menu created in 1 click and synced with the WhatsApp AI Agent!",
        ),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateCategory(e: FormEvent) {
    e.preventDefault();
    if (!restaurantId || !catNameFr.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/menu/categories`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          nameFr: catNameFr.trim(),
          nameEn: catNameEn.trim() || null,
          descriptionFr: catDescFr.trim() || null,
          sortOrder: (data?.categories.length ?? 0) + 1,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new Error(json.error?.message ?? "Échec de création de la catégorie.");
      }
      setCatNameFr("");
      setCatNameEn("");
      setCatDescFr("");
      await loadOverview();
      setFeedback({
        type: "success",
        message: tr("Catégorie ajoutée à votre carte.", "Category added to your menu."),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteCategory(categoryId: string) {
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/menu/categories/${categoryId}`,
        { method: "DELETE" },
      );
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(json.error?.message ?? "Suppression impossible.");
      }
      await loadOverview();
      setFeedback({
        type: "success",
        message: tr("Catégorie supprimée.", "Category removed."),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateItem(e: FormEvent) {
    e.preventDefault();
    if (!restaurantId || !itemCategoryId || !itemNameFr.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/menu/items`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          categoryId: itemCategoryId,
          nameFr: itemNameFr.trim(),
          nameEn: itemNameEn.trim() || null,
          descriptionFr: itemDescFr.trim() || null,
          priceXof: Number(itemPriceXof) || 0,
          dietaryTags: itemTags,
          isAvailable: true,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        throw new Error(json.error?.message ?? "Impossible d'ajouter ce plat.");
      }
      setItemNameFr("");
      setItemNameEn("");
      setItemDescFr("");
      setItemTags([]);
      await loadOverview();
      setFeedback({
        type: "success",
        message: tr("Plat ajouté à la carte digitale.", "Dish added to digital menu."),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleAvailability(itemId: string, nextAvailable: boolean) {
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/menu/items/${itemId}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ isAvailable: nextAvailable }),
        },
      );
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(json.error?.message ?? "Mise à jour impossible.");
      }
      await loadOverview();
      setFeedback({
        type: "success",
        message: nextAvailable
          ? tr("Plat remis en stock sur la carte et WhatsApp IA.", "Item marked back in stock.")
          : tr(
              "Plat marqué épuisé en 1 clic (carte QR, pré-commande & WhatsApp IA).",
              "Item marked sold out in 1 click (QR menu, pre-order & WhatsApp AI).",
            ),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteItem(itemId: string) {
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/menu/items/${itemId}`,
        { method: "DELETE" },
      );
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(json.error?.message ?? "Suppression impossible.");
      }
      await loadOverview();
      setFeedback({
        type: "success",
        message: tr("Plat retiré de la carte.", "Item deleted."),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setBusy(false);
    }
  }

  function toggleDietaryTag(tag: MenuDietaryTagDto) {
    setItemTags((curr) =>
      curr.includes(tag) ? curr.filter((t) => t !== tag) : [...curr, tag],
    );
  }

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4 p-6">
        <Card className="flex flex-col gap-3 p-5">
          <LoadingSkeleton className="h-6 w-52" />
          <LoadingSkeleton className="h-4 w-72 max-w-full" />
        </Card>
      </div>
    );
  }

  return (
    <AppShellL02 me={me}>
      <div className="flex flex-col gap-6">
        <PageHeader
          eyebrow={tr("Vague 4 · Expérience Table & IA", "Wave 4 · Table Experience & AI")}
          title={tr("Carte Digitale QR & Pré-commande", "Digital QR Menu & Pre-order")}
          description={tr(
            "Gérez votre carte en FCFA, basculez un plat en rupture en 1 clic pendant le service, téléchargez vos QR codes par table et alimentez automatiquement votre Agent IA WhatsApp.",
            "Manage your FCFA menu, toggle sold-out dishes in 1 click during service, download per-table QR codes, and automatically feed your WhatsApp AI Agent.",
          )}
          {...(data?.restaurant.slug
            ? {
                actions: (
                  <Link
                    href={`/r/${encodeURIComponent(data.restaurant.slug)}/carte`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={getActionButtonClassName("secondary")}
                  >
                    {tr("Ouvrir la carte publique ↗", "Open public menu ↗")}
                  </Link>
                ),
              }
            : {})}
        />

        <FloatingFeedbackToast
          variant={feedback?.type ?? "success"}
          message={feedback?.message ?? null}
          onDismiss={() => setFeedback(null)}
        />

        {loading && !data ? (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <LoadingSkeleton className="h-48" />
            <LoadingSkeleton className="h-48 lg:col-span-2" />
          </div>
        ) : !data ? (
          <AlertBanner variant="danger">
            {tr(
              "Impossible de charger la carte digitale de l'établissement actif.",
              "Unable to load the digital menu for the active restaurant.",
            )}
          </AlertBanner>
        ) : (
          <>
            {!data.migrationReady ? (
              <AlertBanner variant="pending">
                {tr(
                  "La migration SQL 0022 (Vague 4) n'est pas encore appliquée sur cette base PostgreSQL. Exécutez db:migrate pour activer la carte digitale.",
                  "SQL migration 0022 (Wave 4) has not been applied to this PostgreSQL database yet. Run db:migrate to activate the digital menu.",
                )}
              </AlertBanner>
            ) : null}

            {/* KPIs rapides */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Card className="p-4">
                <p className="text-xs font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("Catégories actives", "Active categories")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-ink)]">
                  {data.categories.length}
                </p>
              </Card>
              <Card className="p-4">
                <p className="text-xs font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("Plats & boissons", "Dishes & drinks")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-ink)]">
                  {totalItemsCount}
                </p>
              </Card>
              <Card className="p-4">
                <p className="text-xs font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("En rupture ce service", "Sold out this service")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-brand-primary)]">
                  {soldOutCount}
                </p>
              </Card>
            </div>

            {/* Ligne supérieure : QR Code par table + Réglages & Seed 1-clic */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              <Card className="flex flex-col justify-between gap-4 p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-bold text-[var(--ros-ink)]">
                      {tr("QR Code Carte & Tables", "Menu & Table QR Code")}
                    </h2>
                    <StatusBadge variant="success">
                      {tr("100 % Local", "100% Local")}
                    </StatusBadge>
                  </div>
                  <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                    {tr(
                      "Imprimez le QR général ou choisissez une table pour afficher son numéro à l'écran du client.",
                      "Print the general menu QR or pick a table so guests see their table badge.",
                    )}
                  </p>

                  <div className="mt-3">
                    <FieldSelect
                      id="menu-qr-table-select"
                      label={tr("Cible du QR Code", "QR Code target")}
                      value={selectedQrTableLabel}
                      onChange={(e) => setSelectedQrTableLabel(e.target.value)}
                    >
                      <option value="">
                        {tr("Carte générale de l'établissement", "General restaurant menu")}
                      </option>
                      {data.tables.map((t) => (
                        <option key={t.id} value={t.label}>
                          {t.label} ({t.zoneName})
                        </option>
                      ))}
                    </FieldSelect>
                  </div>
                </div>

                {qrTargetUrl ? (
                  <LocalQrCodeBadge
                    value={qrTargetUrl}
                    size={164}
                    downloadFilename={
                      selectedQrTableLabel
                        ? `qr-carte-${data.restaurant.slug}-${selectedQrTableLabel}.png`
                        : `qr-carte-${data.restaurant.slug}.png`
                    }
                    caption={
                      selectedQrTableLabel
                        ? tr(
                            `QR dédié — Table ${selectedQrTableLabel}`,
                            `Dedicated QR — Table ${selectedQrTableLabel}`,
                          )
                        : tr("QR général de la carte", "General menu QR")
                    }
                    showDownload
                    showCopyLink
                  />
                ) : null}
              </Card>

              <Card className="flex flex-col justify-between gap-4 p-5 lg:col-span-2">
                <form onSubmit={(e) => void handleSaveSettings(e)} className="flex flex-col gap-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-[var(--ros-ink)]">
                        {tr(
                          "Publication, Pré-commande & Synchronisation IA",
                          "Publishing, Pre-order & AI Sync",
                        )}
                      </h2>
                      <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                        {tr(
                          "L'Agent IA WhatsApp lit automatiquement cette carte (prix FCFA et ruptures du jour).",
                          "The WhatsApp AI Agent automatically reads this live menu (FCFA prices and sold-out dishes).",
                        )}
                      </p>
                    </div>
                    {data.categories.length === 0 && data.permissions.canWrite ? (
                      <ActionButton
                        type="button"
                        variant="secondary"
                        disabled={busy || !data.migrationReady}
                        onClick={() => void handleSeedStarterMenu()}
                      >
                        {tr(
                          "✨ Pré-remplir une carte type en 1 clic",
                          "✨ 1-click starter menu template",
                        )}
                      </ActionButton>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <button
                      type="button"
                      disabled={!data.permissions.canWrite || busy}
                      onClick={() => setDigitalMenuEnabled((v) => !v)}
                      className="flex items-center justify-between gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3.5 py-2.5 text-left text-xs font-semibold text-[var(--ros-ink)] transition hover:border-[var(--ros-brand-primary)] disabled:opacity-60"
                    >
                      <span>
                        {tr(
                          "Activer la carte publique QR (/r/slug/carte)",
                          "Enable public QR digital menu (/r/slug/carte)",
                        )}
                      </span>
                      <span
                        className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition ${
                          digitalMenuEnabled ? "bg-[var(--ros-brand-primary)]" : "bg-[var(--ros-border)]"
                        }`}
                      >
                        <span
                          className={`h-4 w-4 rounded-full bg-white transition ${
                            digitalMenuEnabled ? "translate-x-4" : "translate-x-0"
                          }`}
                        />
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={!data.permissions.canWrite || busy}
                      onClick={() => setPreorderEnabled((v) => !v)}
                      className="flex items-center justify-between gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3.5 py-2.5 text-left text-xs font-semibold text-[var(--ros-ink)] transition hover:border-[var(--ros-brand-primary)] disabled:opacity-60"
                    >
                      <span>
                        {tr(
                          "Autoriser la pré-commande sur réservation confirmée",
                          "Allow dish pre-ordering on confirmed bookings",
                        )}
                      </span>
                      <span
                        className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition ${
                          preorderEnabled ? "bg-[var(--ros-brand-primary)]" : "bg-[var(--ros-border)]"
                        }`}
                      >
                        <span
                          className={`h-4 w-4 rounded-full bg-white transition ${
                            preorderEnabled ? "translate-x-4" : "translate-x-0"
                          }`}
                        />
                      </span>
                    </button>
                  </div>

                  <FieldInput
                    id="menu-highlight-note"
                    label={tr(
                      "Message d'accueil en haut de la carte (optionnel)",
                      "Welcome banner note at top of menu (optional)",
                    )}
                    placeholder={tr(
                      "Ex. Poisson sauvage d'Assinie arrivage du jour — Prix TTC en FCFA",
                      "E.g. Fresh Assinie catch of the day — All prices in XOF incl. tax",
                    )}
                    value={menuHighlightNote}
                    disabled={!data.permissions.canWrite || busy}
                    onChange={(e) => setMenuHighlightNote(e.target.value)}
                  />

                  {data.permissions.canWrite ? (
                    <div className="flex justify-end">
                      <ActionButton type="submit" variant="primary" disabled={busy || !data.migrationReady}>
                        {tr("Enregistrer les réglages", "Save settings")}
                      </ActionButton>
                    </div>
                  ) : null}
                </form>
              </Card>
            </div>

            {/* Formulaires d'ajout rapide Catégorie + Plat */}
            {data.permissions.canWrite && data.migrationReady ? (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <Card className="p-5">
                  <h2 className="text-base font-bold text-[var(--ros-ink)]">
                    {tr("Nouvelle catégorie", "New category")}
                  </h2>
                  <form
                    onSubmit={(e) => void handleCreateCategory(e)}
                    className="mt-3 flex flex-col gap-3"
                  >
                    <FieldInput
                      id="cat-name-fr"
                      label={tr("Nom (Français) *", "Name (French) *")}
                      placeholder={tr("Ex. Grillades & Braises", "E.g. Grillades & Braises")}
                      value={catNameFr}
                      required
                      onChange={(e) => setCatNameFr(e.target.value)}
                    />
                    <FieldInput
                      id="cat-name-en"
                      label={tr("Nom (Anglais, optionnel)", "Name (English, optional)")}
                      placeholder="E.g. Charcoal Grills"
                      value={catNameEn}
                      onChange={(e) => setCatNameEn(e.target.value)}
                    />
                    <FieldInput
                      id="cat-desc-fr"
                      label={tr("Sous-titre (optionnel)", "Subtitle (optional)")}
                      placeholder={tr("Cuissons minute au feu de bois", "Cooked over wood fire")}
                      value={catDescFr}
                      onChange={(e) => setCatDescFr(e.target.value)}
                    />
                    <ActionButton type="submit" variant="primary" disabled={busy}>
                      {tr("Ajouter la catégorie", "Add category")}
                    </ActionButton>
                  </form>
                </Card>

                <Card className="p-5 lg:col-span-2">
                  <h2 className="text-base font-bold text-[var(--ros-ink)]">
                    {tr("Ajouter un plat ou une boisson", "Add a dish or drink")}
                  </h2>
                  {data.categories.length === 0 ? (
                    <p className="mt-2 text-sm text-[var(--ros-text-muted)]">
                      {tr(
                        "Créez d'abord une catégorie à gauche ou cliquez sur « Pré-remplir une carte type en 1 clic » ci-dessus.",
                        "Create a category on the left first, or click '1-click starter menu template' above.",
                      )}
                    </p>
                  ) : (
                    <form
                      onSubmit={(e) => void handleCreateItem(e)}
                      className="mt-3 flex flex-col gap-3"
                    >
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <FieldSelect
                          id="item-category"
                          label={tr("Catégorie *", "Category *")}
                          value={itemCategoryId}
                          onChange={(e) => setItemCategoryId(e.target.value)}
                        >
                          {data.categories.map((c) => (
                            <option key={c.id} value={c.id}>
                              {isEn && c.nameEn ? c.nameEn : c.nameFr}
                            </option>
                          ))}
                        </FieldSelect>

                        <FieldInput
                          id="item-price-xof"
                          type="number"
                          min={0}
                          step={100}
                          label={tr("Prix TTC (FCFA) *", "Price (XOF) *")}
                          value={itemPriceXof}
                          required
                          onChange={(e) => setItemPriceXof(e.target.value)}
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <FieldInput
                          id="item-name-fr"
                          label={tr("Nom du plat (Français) *", "Dish name (French) *")}
                          placeholder={tr(
                            "Ex. Gambas géantes flambées",
                            "E.g. Gambas géantes flambées",
                          )}
                          value={itemNameFr}
                          required
                          onChange={(e) => setItemNameFr(e.target.value)}
                        />
                        <FieldInput
                          id="item-name-en"
                          label={tr("Nom (Anglais, optionnel)", "Name (English, optional)")}
                          placeholder="E.g. Flambéed King Prawns"
                          value={itemNameEn}
                          onChange={(e) => setItemNameEn(e.target.value)}
                        />
                      </div>

                      <FieldInput
                        id="item-desc-fr"
                        label={tr("Description & accompagnements", "Description & sides")}
                        placeholder={tr(
                          "Ex. Servies avec riz parfumé ou alloco maison",
                          "E.g. Served with fragrant rice or crispy plantain",
                        )}
                        value={itemDescFr}
                        onChange={(e) => setItemDescFr(e.target.value)}
                      />

                      <div>
                        <p className="mb-1.5 text-xs font-semibold text-[var(--ros-text-muted)]">
                          {tr("Badges alimentaires & repères :", "Dietary & highlight tags:")}
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {ALL_DIETARY_TAGS.map((tag) => {
                            const active = itemTags.includes(tag.code);
                            return (
                              <button
                                key={tag.code}
                                type="button"
                                onClick={() => toggleDietaryTag(tag.code)}
                                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                                  active
                                    ? "bg-[var(--ros-brand-primary)] text-white"
                                    : "border border-[var(--ros-border)] bg-[var(--ros-bg)] text-[var(--ros-ink)]"
                                }`}
                              >
                                {isEn ? tag.en : tag.fr}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="flex justify-end">
                        <ActionButton type="submit" variant="primary" disabled={busy}>
                          {tr("Ajouter à la carte", "Add to menu")}
                        </ActionButton>
                      </div>
                    </form>
                  )}
                </Card>
              </div>
            ) : null}

            {/* Liste de la carte avec bouton Rupture 1-clic */}
            <div className="flex flex-col gap-4">
              {data.categories.map((cat) => (
                <Card key={cat.id} className="p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ros-border)] pb-3">
                    <div>
                      <h3 className="text-lg font-bold text-[var(--ros-ink)]">
                        {cat.nameFr}
                        {cat.nameEn ? (
                          <span className="ml-2 text-xs font-normal text-[var(--ros-text-muted)]">
                            / {cat.nameEn}
                          </span>
                        ) : null}
                      </h3>
                      {cat.descriptionFr ? (
                        <p className="text-xs text-[var(--ros-text-muted)]">
                          {cat.descriptionFr}
                        </p>
                      ) : null}
                    </div>
                    {data.permissions.canWrite ? (
                      <ActionButton
                        variant="danger"
                        className="min-h-[32px] px-3 py-1 text-xs"
                        disabled={busy}
                        onClick={() => void handleDeleteCategory(cat.id)}
                      >
                        {tr("Supprimer catégorie", "Delete category")}
                      </ActionButton>
                    ) : null}
                  </div>

                  {cat.items.length === 0 ? (
                    <p className="mt-3 text-xs text-[var(--ros-text-muted)]">
                      {tr("Aucun plat dans cette catégorie.", "No dish in this category yet.")}
                    </p>
                  ) : (
                    <div className="mt-3.5 divide-y divide-[var(--ros-border)]">
                      {cat.items.map((item) => (
                        <div
                          key={item.id}
                          className="flex flex-col justify-between gap-3 py-3 sm:flex-row sm:items-center"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-[var(--ros-ink)]">
                                {item.nameFr}
                              </span>
                              <span className="text-sm font-bold text-[var(--ros-brand-primary)]">
                                {formatXofPrice(item.priceXof)}
                              </span>
                              {item.isAvailable ? (
                                <StatusBadge variant="success">
                                  {tr("En stock", "In stock")}
                                </StatusBadge>
                              ) : (
                                <StatusBadge variant="danger">
                                  {tr("Épuisé ce service", "Sold out")}
                                </StatusBadge>
                              )}
                            </div>
                            {item.descriptionFr ? (
                              <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                                {item.descriptionFr}
                              </p>
                            ) : null}
                            {item.dietaryTags.length > 0 ? (
                              <div className="mt-1.5 flex flex-wrap gap-1">
                                {item.dietaryTags.map((tag) => (
                                  <NeutralBadge key={tag}>{tag}</NeutralBadge>
                                ))}
                              </div>
                            ) : null}
                          </div>

                          {data.permissions.canWrite ? (
                            <div className="flex shrink-0 flex-wrap items-center gap-2">
                              <ActionButton
                                variant="secondary"
                                className="min-h-[34px] px-3 py-1 text-xs"
                                disabled={busy}
                                onClick={() =>
                                  void handleToggleAvailability(item.id, !item.isAvailable)
                                }
                              >
                                {item.isAvailable
                                  ? tr("Marquer épuisé (1 clic)", "Mark sold out (1-click)")
                                  : tr("Remettre en stock", "Back in stock")}
                              </ActionButton>
                              <ActionButton
                                variant="danger"
                                className="min-h-[34px] px-2.5 py-1 text-xs"
                                disabled={busy}
                                onClick={() => void handleDeleteItem(item.id)}
                              >
                                {tr("Retirer", "Delete")}
                              </ActionButton>
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              ))}
            </div>
          </>
        )}
      </div>
    </AppShellL02>
  );
}
