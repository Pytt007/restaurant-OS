import "server-only";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import { actorHasPermission, type TenantActor } from "@/lib/rbac";
import {
  buildRestaurantLogoPublicUrl,
  isMissingLogoColumnError,
} from "@/lib/restaurant-logo";
import type {
  CreateMenuCategoryBody,
  CreateMenuItemBody,
  MenuCategoryDto,
  MenuDietaryTagDto,
  MenuItemDto,
  PatchMenuCategoryBody,
  PatchMenuItemBody,
  PublicDigitalMenuData,
  PutDigitalMenuSettingsBody,
  PutGuestPreorderBody,
  ReservationPreorderLineDto,
  ReservationPreorderSummaryDto,
  StaffDigitalMenuOverviewData,
} from "@ros/contracts";
import type { PoolClient } from "@ros/db";

export class DigitalMenuEngineError extends Error {
  readonly status: number;
  readonly code:
    | "INVALID_INPUT"
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "CONFLICT"
    | "LINK_EXPIRED"
    | "BUSINESS_RULE"
    | "PROVIDER_UNAVAILABLE";

  constructor(
    status: number,
    code: DigitalMenuEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "DigitalMenuEngineError";
    this.status = status;
    this.code = code;
  }
}

const VALID_DIETARY_TAGS = new Set<MenuDietaryTagDto>([
  "signature",
  "vegetarian",
  "vegan",
  "halal",
  "gluten_free",
  "spicy",
  "seafood",
  "popular",
]);

function resolveAppBaseUrl(): string {
  return (
    process.env.APP_URL?.trim().replace(/\/+$/, "") ||
    process.env.BETTER_AUTH_URL?.trim().replace(/\/+$/, "") ||
    "http://localhost:3000"
  );
}

export function buildPublicDigitalMenuUrl(slug: string): string {
  return `${resolveAppBaseUrl()}/r/${encodeURIComponent(slug)}/carte`;
}

export function canReadDigitalMenu(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "dashboard:read") ||
    actorHasPermission(actor, "table:read") ||
    actorHasPermission(actor, "reservation:read")
  );
}

export function canWriteDigitalMenu(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "table:write") ||
    actorHasPermission(actor, "schedule:write")
  );
}

export async function hasDigitalMenuSchemaInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT (
       to_regclass('public.menu_categories') IS NOT NULL
       AND to_regclass('public.menu_items') IS NOT NULL
       AND to_regclass('public.reservation_preorders') IS NOT NULL
       AND EXISTS (
         SELECT 1
         FROM pg_attribute
         WHERE attrelid = to_regclass('public.restaurants')
           AND attname = 'digital_menu_enabled'
           AND NOT attisdropped
       )
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

function sanitizeDietaryTags(raw: readonly string[] | null | undefined): MenuDietaryTagDto[] {
  if (!Array.isArray(raw)) return [];
  const out: MenuDietaryTagDto[] = [];
  for (const tag of raw) {
    if (VALID_DIETARY_TAGS.has(tag as MenuDietaryTagDto) && !out.includes(tag as MenuDietaryTagDto)) {
      out.push(tag as MenuDietaryTagDto);
    }
  }
  return out.slice(0, 8);
}

interface CategoryRow {
  id: string;
  name_fr: string;
  name_en: string | null;
  description_fr: string | null;
  description_en: string | null;
  sort_order: number;
  is_active: boolean;
}

interface ItemRow {
  id: string;
  category_id: string;
  name_fr: string;
  name_en: string | null;
  description_fr: string | null;
  description_en: string | null;
  price_xof: number;
  dietary_tags: string[] | null;
  is_available: boolean;
  is_active: boolean;
  sort_order: number;
}

function mapMenuItemRow(row: ItemRow): MenuItemDto {
  return {
    id: row.id,
    categoryId: row.category_id,
    nameFr: row.name_fr,
    nameEn: row.name_en,
    descriptionFr: row.description_fr,
    descriptionEn: row.description_en,
    priceXof: Number(row.price_xof),
    dietaryTags: sanitizeDietaryTags(row.dietary_tags),
    isAvailable: Boolean(row.is_available),
    isActive: Boolean(row.is_active),
    sortOrder: Number(row.sort_order),
  };
}

async function loadCategoriesWithItemsInTx(
  client: PoolClient,
  restaurantId: string,
  options?: { activeOnly?: boolean },
): Promise<MenuCategoryDto[]> {
  const activeOnly = Boolean(options?.activeOnly);

  const catRes = await client.query<CategoryRow>(
    `SELECT id, name_fr, name_en, description_fr, description_en, sort_order, is_active
     FROM menu_categories
     WHERE restaurant_id = $1
       ${activeOnly ? "AND is_active = true" : ""}
     ORDER BY sort_order ASC, created_at ASC`,
    [restaurantId],
  );

  const itemRes = await client.query<ItemRow>(
    `SELECT id, category_id, name_fr, name_en, description_fr, description_en,
            price_xof, dietary_tags, is_available, is_active, sort_order
     FROM menu_items
     WHERE restaurant_id = $1
       ${activeOnly ? "AND is_active = true" : ""}
     ORDER BY sort_order ASC, created_at ASC`,
    [restaurantId],
  );

  const itemsByCat = new Map<string, MenuItemDto[]>();
  for (const row of itemRes.rows) {
    const list = itemsByCat.get(row.category_id) ?? [];
    list.push(mapMenuItemRow(row));
    itemsByCat.set(row.category_id, list);
  }

  return catRes.rows.map((cat) => ({
    id: cat.id,
    nameFr: cat.name_fr,
    nameEn: cat.name_en,
    descriptionFr: cat.description_fr,
    descriptionEn: cat.description_en,
    sortOrder: Number(cat.sort_order),
    isActive: Boolean(cat.is_active),
    items: itemsByCat.get(cat.id) ?? [],
  }));
}

export async function getStaffDigitalMenuOverviewInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
): Promise<StaffDigitalMenuOverviewData> {
  if (!canReadDigitalMenu(actor)) {
    throw new DigitalMenuEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }

  const migrationReady = await hasDigitalMenuSchemaInTx(client);

  const tablesRes = await client.query<{
    id: string;
    label: string;
    zone_name: string;
  }>(
    `SELECT t.id, t.label, z.name AS zone_name
     FROM dining_tables t
     INNER JOIN zones z ON z.id = t.zone_id AND z.restaurant_id = t.restaurant_id
     WHERE t.restaurant_id = $1 AND t.is_active = true AND z.is_active = true
     ORDER BY z.sort_order ASC, t.label ASC`,
    [restaurantId],
  );

  const tables = tablesRes.rows.map((r) => ({
    id: r.id,
    label: r.label,
    zoneName: r.zone_name,
  }));

  if (!migrationReady) {
    const baseRes = await client.query<{ name: string; slug: string }>(
      `SELECT name, slug FROM restaurants WHERE id = $1 LIMIT 1`,
      [restaurantId],
    );
    const base = baseRes.rows[0];
    if (!base) {
      throw new DigitalMenuEngineError(404, "NOT_FOUND", "Établissement introuvable.");
    }
    return {
      restaurant: {
        id: restaurantId,
        name: base.name,
        slug: base.slug,
        publicMenuUrl: buildPublicDigitalMenuUrl(base.slug),
        digitalMenuEnabled: false,
        preorderEnabled: false,
        menuHighlightNote: null,
      },
      tables,
      categories: [],
      permissions: { canWrite: canWriteDigitalMenu(actor) },
      migrationReady: false,
    };
  }

  const restRes = await client.query<{
    name: string;
    slug: string;
    digital_menu_enabled: boolean;
    preorder_enabled: boolean;
    menu_highlight_note: string | null;
  }>(
    `SELECT name, slug, digital_menu_enabled, preorder_enabled, menu_highlight_note
     FROM restaurants
     WHERE id = $1
     LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new DigitalMenuEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const categories = await loadCategoriesWithItemsInTx(client, restaurantId);

  return {
    restaurant: {
      id: restaurantId,
      name: rest.name,
      slug: rest.slug,
      publicMenuUrl: buildPublicDigitalMenuUrl(rest.slug),
      digitalMenuEnabled: Boolean(rest.digital_menu_enabled),
      preorderEnabled: Boolean(rest.preorder_enabled),
      menuHighlightNote: rest.menu_highlight_note,
    },
    tables,
    categories,
    permissions: { canWrite: canWriteDigitalMenu(actor) },
    migrationReady: true,
  };
}

export async function updateDigitalMenuSettingsInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: PutDigitalMenuSettingsBody,
): Promise<StaffDigitalMenuOverviewData> {
  if (!canWriteDigitalMenu(actor)) {
    throw new DigitalMenuEngineError(
      403,
      "FORBIDDEN",
      "Droits insuffisants pour modifier la carte digitale.",
    );
  }
  if (!(await hasDigitalMenuSchemaInTx(client))) {
    throw new DigitalMenuEngineError(
      409,
      "BUSINESS_RULE",
      "La migration SQL 0022 (Menu digital Vague 4) doit être appliquée.",
    );
  }

  const cleanNote = body.menuHighlightNote?.trim() ? body.menuHighlightNote.trim() : null;

  await client.query(
    `UPDATE restaurants
     SET digital_menu_enabled = $2,
         preorder_enabled = $3,
         menu_highlight_note = $4,
         updated_at = now()
     WHERE id = $1`,
    [restaurantId, body.digitalMenuEnabled, body.preorderEnabled, cleanNote],
  );

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId,
    actorUserId: actor.userId,
    actorKind: actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "sensitive_settings",
    action: "digital_menu_settings_updated",
    objectKind: "restaurant",
    objectId: restaurantId,
    diff: {
      digitalMenuEnabled: body.digitalMenuEnabled,
      preorderEnabled: body.preorderEnabled,
    },
  });

  return getStaffDigitalMenuOverviewInTx(client, restaurantId, actor);
}

export async function createMenuCategoryInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: CreateMenuCategoryBody,
): Promise<MenuCategoryDto> {
  if (!canWriteDigitalMenu(actor)) {
    throw new DigitalMenuEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  if (!(await hasDigitalMenuSchemaInTx(client))) {
    throw new DigitalMenuEngineError(
      409,
      "BUSINESS_RULE",
      "La migration SQL 0022 (Menu digital Vague 4) doit être appliquée.",
    );
  }

  const res = await client.query<CategoryRow>(
    `INSERT INTO menu_categories (
       restaurant_id, name_fr, name_en, description_fr, description_en, sort_order, is_active
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, name_fr, name_en, description_fr, description_en, sort_order, is_active`,
    [
      restaurantId,
      body.nameFr.trim(),
      body.nameEn?.trim() || null,
      body.descriptionFr?.trim() || null,
      body.descriptionEn?.trim() || null,
      body.sortOrder,
      body.isActive,
    ],
  );
  const cat = res.rows[0]!;
  return {
    id: cat.id,
    nameFr: cat.name_fr,
    nameEn: cat.name_en,
    descriptionFr: cat.description_fr,
    descriptionEn: cat.description_en,
    sortOrder: Number(cat.sort_order),
    isActive: Boolean(cat.is_active),
    items: [],
  };
}

export async function updateMenuCategoryInTx(
  client: PoolClient,
  restaurantId: string,
  categoryId: string,
  actor: TenantActor,
  body: PatchMenuCategoryBody,
): Promise<MenuCategoryDto> {
  if (!canWriteDigitalMenu(actor)) {
    throw new DigitalMenuEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }

  const curRes = await client.query<CategoryRow>(
    `SELECT id, name_fr, name_en, description_fr, description_en, sort_order, is_active
     FROM menu_categories
     WHERE restaurant_id = $1 AND id = $2
     FOR UPDATE`,
    [restaurantId, categoryId],
  );
  const cur = curRes.rows[0];
  if (!cur) {
    throw new DigitalMenuEngineError(404, "NOT_FOUND", "Catégorie introuvable.");
  }

  const nextNameFr = body.nameFr !== undefined ? body.nameFr.trim() : cur.name_fr;
  const nextNameEn =
    body.nameEn !== undefined ? body.nameEn?.trim() || null : cur.name_en;
  const nextDescFr =
    body.descriptionFr !== undefined ? body.descriptionFr?.trim() || null : cur.description_fr;
  const nextDescEn =
    body.descriptionEn !== undefined ? body.descriptionEn?.trim() || null : cur.description_en;
  const nextSort = body.sortOrder !== undefined ? body.sortOrder : Number(cur.sort_order);
  const nextActive = body.isActive !== undefined ? body.isActive : Boolean(cur.is_active);

  const upd = await client.query<CategoryRow>(
    `UPDATE menu_categories
     SET name_fr = $3,
         name_en = $4,
         description_fr = $5,
         description_en = $6,
         sort_order = $7,
         is_active = $8,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, name_fr, name_en, description_fr, description_en, sort_order, is_active`,
    [
      restaurantId,
      categoryId,
      nextNameFr,
      nextNameEn,
      nextDescFr,
      nextDescEn,
      nextSort,
      nextActive,
    ],
  );
  const row = upd.rows[0]!;
  const itemRes = await client.query<ItemRow>(
    `SELECT id, category_id, name_fr, name_en, description_fr, description_en,
            price_xof, dietary_tags, is_available, is_active, sort_order
     FROM menu_items
     WHERE restaurant_id = $1 AND category_id = $2
     ORDER BY sort_order ASC, created_at ASC`,
    [restaurantId, categoryId],
  );

  return {
    id: row.id,
    nameFr: row.name_fr,
    nameEn: row.name_en,
    descriptionFr: row.description_fr,
    descriptionEn: row.description_en,
    sortOrder: Number(row.sort_order),
    isActive: Boolean(row.is_active),
    items: itemRes.rows.map(mapMenuItemRow),
  };
}

export async function deleteMenuCategoryInTx(
  client: PoolClient,
  restaurantId: string,
  categoryId: string,
  actor: TenantActor,
): Promise<void> {
  if (!canWriteDigitalMenu(actor)) {
    throw new DigitalMenuEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  const del = await client.query(
    `DELETE FROM menu_categories WHERE restaurant_id = $1 AND id = $2`,
    [restaurantId, categoryId],
  );
  if (del.rowCount === 0) {
    throw new DigitalMenuEngineError(404, "NOT_FOUND", "Catégorie introuvable.");
  }
}

export async function createMenuItemInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: CreateMenuItemBody,
): Promise<MenuItemDto> {
  if (!canWriteDigitalMenu(actor)) {
    throw new DigitalMenuEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  if (!(await hasDigitalMenuSchemaInTx(client))) {
    throw new DigitalMenuEngineError(
      409,
      "BUSINESS_RULE",
      "La migration SQL 0022 (Menu digital Vague 4) doit être appliquée.",
    );
  }

  const catCheck = await client.query(
    `SELECT 1 FROM menu_categories WHERE restaurant_id = $1 AND id = $2 LIMIT 1`,
    [restaurantId, body.categoryId],
  );
  if (catCheck.rowCount === 0) {
    throw new DigitalMenuEngineError(404, "NOT_FOUND", "Catégorie parente introuvable.");
  }

  const tags = sanitizeDietaryTags(body.dietaryTags);
  const res = await client.query<ItemRow>(
    `INSERT INTO menu_items (
       restaurant_id, category_id, name_fr, name_en, description_fr, description_en,
       price_xof, dietary_tags, is_available, is_active, sort_order
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9, $10, $11)
     RETURNING id, category_id, name_fr, name_en, description_fr, description_en,
               price_xof, dietary_tags, is_available, is_active, sort_order`,
    [
      restaurantId,
      body.categoryId,
      body.nameFr.trim(),
      body.nameEn?.trim() || null,
      body.descriptionFr?.trim() || null,
      body.descriptionEn?.trim() || null,
      body.priceXof,
      tags,
      body.isAvailable,
      body.isActive,
      body.sortOrder,
    ],
  );
  return mapMenuItemRow(res.rows[0]!);
}

export async function updateMenuItemInTx(
  client: PoolClient,
  restaurantId: string,
  itemId: string,
  actor: TenantActor,
  body: PatchMenuItemBody,
): Promise<MenuItemDto> {
  if (!canWriteDigitalMenu(actor)) {
    throw new DigitalMenuEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }

  const curRes = await client.query<ItemRow>(
    `SELECT id, category_id, name_fr, name_en, description_fr, description_en,
            price_xof, dietary_tags, is_available, is_active, sort_order
     FROM menu_items
     WHERE restaurant_id = $1 AND id = $2
     FOR UPDATE`,
    [restaurantId, itemId],
  );
  const cur = curRes.rows[0];
  if (!cur) {
    throw new DigitalMenuEngineError(404, "NOT_FOUND", "Plat ou boisson introuvable.");
  }

  const nextCategoryId = body.categoryId ?? cur.category_id;
  if (nextCategoryId !== cur.category_id) {
    const catCheck = await client.query(
      `SELECT 1 FROM menu_categories WHERE restaurant_id = $1 AND id = $2 LIMIT 1`,
      [restaurantId, nextCategoryId],
    );
    if (catCheck.rowCount === 0) {
      throw new DigitalMenuEngineError(404, "NOT_FOUND", "Nouvelle catégorie introuvable.");
    }
  }

  const nextNameFr = body.nameFr !== undefined ? body.nameFr.trim() : cur.name_fr;
  const nextNameEn =
    body.nameEn !== undefined ? body.nameEn?.trim() || null : cur.name_en;
  const nextDescFr =
    body.descriptionFr !== undefined ? body.descriptionFr?.trim() || null : cur.description_fr;
  const nextDescEn =
    body.descriptionEn !== undefined ? body.descriptionEn?.trim() || null : cur.description_en;
  const nextPrice = body.priceXof !== undefined ? body.priceXof : Number(cur.price_xof);
  const nextTags =
    body.dietaryTags !== undefined
      ? sanitizeDietaryTags(body.dietaryTags)
      : sanitizeDietaryTags(cur.dietary_tags);
  const nextAvailable =
    body.isAvailable !== undefined ? body.isAvailable : Boolean(cur.is_available);
  const nextActive = body.isActive !== undefined ? body.isActive : Boolean(cur.is_active);
  const nextSort = body.sortOrder !== undefined ? body.sortOrder : Number(cur.sort_order);

  const upd = await client.query<ItemRow>(
    `UPDATE menu_items
     SET category_id = $3,
         name_fr = $4,
         name_en = $5,
         description_fr = $6,
         description_en = $7,
         price_xof = $8,
         dietary_tags = $9::text[],
         is_available = $10,
         is_active = $11,
         sort_order = $12,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, category_id, name_fr, name_en, description_fr, description_en,
               price_xof, dietary_tags, is_available, is_active, sort_order`,
    [
      restaurantId,
      itemId,
      nextCategoryId,
      nextNameFr,
      nextNameEn,
      nextDescFr,
      nextDescEn,
      nextPrice,
      nextTags,
      nextAvailable,
      nextActive,
      nextSort,
    ],
  );
  return mapMenuItemRow(upd.rows[0]!);
}

export async function deleteMenuItemInTx(
  client: PoolClient,
  restaurantId: string,
  itemId: string,
  actor: TenantActor,
): Promise<void> {
  if (!canWriteDigitalMenu(actor)) {
    throw new DigitalMenuEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  const del = await client.query(
    `DELETE FROM menu_items WHERE restaurant_id = $1 AND id = $2`,
    [restaurantId, itemId],
  );
  if (del.rowCount === 0) {
    throw new DigitalMenuEngineError(404, "NOT_FOUND", "Plat ou boisson introuvable.");
  }
}

/**
 * Pré-remplissage en 1 clic d'une carte gastronomique bilingue FR/EN en FCFA
 * (idéal pour qu'un restaurateur démarre sa carte QR et son Agent IA en 3 secondes).
 */
export async function seedStarterDigitalMenuInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
): Promise<StaffDigitalMenuOverviewData> {
  if (!canWriteDigitalMenu(actor)) {
    throw new DigitalMenuEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  if (!(await hasDigitalMenuSchemaInTx(client))) {
    throw new DigitalMenuEngineError(
      409,
      "BUSINESS_RULE",
      "La migration SQL 0022 (Menu digital Vague 4) doit être appliquée.",
    );
  }

  const existing = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM menu_categories WHERE restaurant_id = $1`,
    [restaurantId],
  );
  if (Number(existing.rows[0]?.cnt ?? 0) > 0) {
    throw new DigitalMenuEngineError(
      409,
      "CONFLICT",
      "Votre carte contient déjà des catégories. Ajoutez ou modifiez vos plats directement.",
    );
  }

  const starterCategories: Array<{
    nameFr: string;
    nameEn: string;
    descriptionFr: string;
    descriptionEn: string;
    sortOrder: number;
    items: Array<{
      nameFr: string;
      nameEn: string;
      descriptionFr: string;
      descriptionEn: string;
      priceXof: number;
      tags: MenuDietaryTagDto[];
    }>;
  }> = [
    {
      nameFr: "Entrées & Partage",
      nameEn: "Starters & Sharing",
      descriptionFr: "Pour ouvrir l'appétit autour de la table",
      descriptionEn: "Fresh bites to share around the table",
      sortOrder: 1,
      items: [
        {
          nameFr: "Carpaccio de mérou agrumes & passion",
          nameEn: "Citrus & passionfruit grouper carpaccio",
          descriptionFr: "Mérou de ligne mariné au citron vert, fruit de la passion et huile d'herbes.",
          descriptionEn: "Line-caught grouper marinated with lime, passionfruit and herb oil.",
          priceXof: 7500,
          tags: ["signature", "seafood", "gluten_free"],
        },
        {
          nameFr: "Alloco croustillant & guacamole épicé",
          nameEn: "Crispy plantain alloco & spiced guacamole",
          descriptionFr: "Banane plantain mûre dorée minute, avocat écrasé au gingembre doux.",
          descriptionEn: "Golden ripe plantain served hot with ginger-spiced smashed avocado.",
          priceXof: 5000,
          tags: ["vegetarian", "vegan", "gluten_free", "popular"],
        },
      ],
    },
    {
      nameFr: "Spécialités & Braises",
      nameEn: "Signatures & Charcoal Grills",
      descriptionFr: "Cuissons minute au charbon de bois et accompagnements maison",
      descriptionEn: "Cooked to order over charcoal with house sides",
      sortOrder: 2,
      items: [
        {
          nameFr: "Bar entier braisé & attiéké grand-bassam",
          nameEn: "Whole grilled sea bass & Grand-Bassam attieke",
          descriptionFr: "Bar frais grillé aux épices douces, tomate-oignon mariné et attiéké.",
          descriptionEn: "Fresh whole sea bass grilled with mild spices, tomato-onion relish & attieke.",
          priceXof: 14500,
          tags: ["signature", "seafood", "halal", "popular"],
        },
        {
          nameFr: "Choukouya de filet de bœuf & frites d'igname",
          nameEn: "Beef tenderloin choukouya & yam fries",
          descriptionFr: "Filet de bœuf mariné façon choukouya, oignons confits et igname croustillante.",
          descriptionEn: "Ivorian spiced beef tenderloin skewers, caramelized onions & crispy yam fries.",
          priceXof: 13500,
          tags: ["halal", "spicy", "popular"],
        },
        {
          nameFr: "Risotto crémeux aux champignons & huile de truffe",
          nameEn: "Creamy wild mushroom & truffle risotto",
          descriptionFr: "Riz carnaroli lié au parmesan affiné et poêlée forestière.",
          descriptionEn: "Carnaroli rice finished with aged parmesan and roasted mushrooms.",
          priceXof: 11500,
          tags: ["vegetarian", "gluten_free"],
        },
      ],
    },
    {
      nameFr: "Desserts & Cocktails Signature",
      nameEn: "Desserts & Signature Mocktails",
      descriptionFr: "Douceurs cacao ivoirien & créations fraîches",
      descriptionEn: "Ivorian cocoa sweets & refreshing house drinks",
      sortOrder: 3,
      items: [
        {
          nameFr: "Mi-cuit chocolat grand cru de Côte d'Ivoire",
          nameEn: "Warm Ivorian grand cru chocolate lava cake",
          descriptionFr: "Cœur coulant cacao 70 % et glace vanille bourbon.",
          descriptionEn: "70% Ivorian dark chocolate molten center & bourbon vanilla ice cream.",
          priceXof: 6000,
          tags: ["signature", "vegetarian", "popular"],
        },
        {
          nameFr: "Élixir Bissap, Menthe fraîche & Gingembre",
          nameEn: "Hibiscus Bissap, Fresh Mint & Ginger Elixir",
          descriptionFr: "Infusion maison glacée sans alcool, fleurs d'hibiscus et gingembre pressé.",
          descriptionEn: "Alcohol-free chilled house hibiscus infusion with pressed ginger & mint.",
          priceXof: 3500,
          tags: ["vegan", "halal", "gluten_free"],
        },
      ],
    },
  ];

  for (const cat of starterCategories) {
    const catIns = await client.query<{ id: string }>(
      `INSERT INTO menu_categories (
         restaurant_id, name_fr, name_en, description_fr, description_en, sort_order, is_active
       )
       VALUES ($1, $2, $3, $4, $5, $6, true)
       RETURNING id`,
      [
        restaurantId,
        cat.nameFr,
        cat.nameEn,
        cat.descriptionFr,
        cat.descriptionEn,
        cat.sortOrder,
      ],
    );
    const catId = catIns.rows[0]!.id;
    let itemSort = 1;
    for (const item of cat.items) {
      await client.query(
        `INSERT INTO menu_items (
           restaurant_id, category_id, name_fr, name_en, description_fr, description_en,
           price_xof, dietary_tags, is_available, is_active, sort_order
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], true, true, $9)`,
        [
          restaurantId,
          catId,
          item.nameFr,
          item.nameEn,
          item.descriptionFr,
          item.descriptionEn,
          item.priceXof,
          item.tags,
          itemSort,
        ],
      );
      itemSort += 1;
    }
  }

  await client.query(
    `UPDATE restaurants
     SET digital_menu_enabled = true,
         preorder_enabled = true,
         menu_highlight_note = COALESCE(
           menu_highlight_note,
           'Prix affichés en FCFA TTC — Signalez vos allergies à notre équipe lors de votre commande.'
         ),
         updated_at = now()
     WHERE id = $1`,
    [restaurantId],
  );

  return getStaffDigitalMenuOverviewInTx(client, restaurantId, actor);
}

export async function loadPublicDigitalMenuInTx(
  client: PoolClient,
  restaurantId: string,
): Promise<PublicDigitalMenuData | null> {
  const migrationReady = await hasDigitalMenuSchemaInTx(client);

  type RestRow = {
    name: string;
    slug: string;
    public_description: string | null;
    logo_updated_at?: Date | null;
    digital_menu_enabled?: boolean;
    preorder_enabled?: boolean;
    menu_highlight_note?: string | null;
  };

  let rest: RestRow | undefined;
  if (migrationReady) {
    try {
      const res = await client.query<RestRow>(
        `SELECT name, slug, public_description, logo_updated_at,
                digital_menu_enabled, preorder_enabled, menu_highlight_note
         FROM restaurants
         WHERE id = $1
         LIMIT 1`,
        [restaurantId],
      );
      rest = res.rows[0];
    } catch (err) {
      if (!isMissingLogoColumnError(err)) throw err;
      const res = await client.query<RestRow>(
        `SELECT name, slug, public_description,
                digital_menu_enabled, preorder_enabled, menu_highlight_note
         FROM restaurants
         WHERE id = $1
         LIMIT 1`,
        [restaurantId],
      );
      rest = res.rows[0];
    }
  } else {
    const res = await client.query<RestRow>(
      `SELECT name, slug, public_description
       FROM restaurants
       WHERE id = $1
       LIMIT 1`,
      [restaurantId],
    );
    rest = res.rows[0];
  }

  if (!rest) return null;

  const digitalMenuEnabled = migrationReady ? Boolean(rest.digital_menu_enabled) : false;
  const preorderEnabled = migrationReady ? Boolean(rest.preorder_enabled) : false;
  const categories =
    migrationReady && digitalMenuEnabled
      ? await loadCategoriesWithItemsInTx(client, restaurantId, { activeOnly: true })
      : [];

  return {
    restaurant: {
      name: rest.name,
      slug: rest.slug,
      logoUrl: buildRestaurantLogoPublicUrl(rest.slug, rest.logo_updated_at),
      publicDescription: rest.public_description,
      digitalMenuEnabled,
      preorderEnabled,
      menuHighlightNote: rest.menu_highlight_note ?? null,
    },
    categories: categories.filter((c) => c.items.length > 0),
  };
}

export async function loadReservationPreorderSummaryInTx(
  client: PoolClient,
  restaurantId: string,
  reservationId: string,
): Promise<ReservationPreorderSummaryDto> {
  if (!(await hasDigitalMenuSchemaInTx(client))) {
    return {
      enabled: false,
      totalItemsCount: 0,
      estimatedTotalXof: 0,
      lines: [],
    };
  }

  const restRes = await client.query<{
    digital_menu_enabled: boolean;
    preorder_enabled: boolean;
  }>(
    `SELECT digital_menu_enabled, preorder_enabled
     FROM restaurants
     WHERE id = $1
     LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  const enabled = Boolean(rest?.digital_menu_enabled && rest?.preorder_enabled);

  const linesRes = await client.query<{
    id: string;
    menu_item_id: string | null;
    item_name_snapshot: string;
    unit_price_xof: number;
    quantity: number;
    guest_note: string | null;
  }>(
    `SELECT id, menu_item_id, item_name_snapshot, unit_price_xof, quantity, guest_note
     FROM reservation_preorders
     WHERE restaurant_id = $1 AND reservation_id = $2
     ORDER BY created_at ASC`,
    [restaurantId, reservationId],
  );

  let totalItemsCount = 0;
  let estimatedTotalXof = 0;
  const lines: ReservationPreorderLineDto[] = linesRes.rows.map((r) => {
    const qty = Number(r.quantity);
    const unit = Number(r.unit_price_xof);
    const lineTotal = qty * unit;
    totalItemsCount += qty;
    estimatedTotalXof += lineTotal;
    return {
      id: r.id,
      menuItemId: r.menu_item_id,
      itemName: r.item_name_snapshot,
      unitPriceXof: unit,
      quantity: qty,
      lineTotalXof: lineTotal,
      guestNote: r.guest_note,
    };
  });

  return {
    enabled,
    totalItemsCount,
    estimatedTotalXof,
    lines,
  };
}

export async function saveGuestReservationPreorderInTx(
  client: PoolClient,
  restaurantId: string,
  reservationId: string,
  body: PutGuestPreorderBody,
): Promise<ReservationPreorderSummaryDto> {
  if (!(await hasDigitalMenuSchemaInTx(client))) {
    throw new DigitalMenuEngineError(
      409,
      "BUSINESS_RULE",
      "La pré-commande en ligne n'est pas disponible sur cet établissement.",
    );
  }

  const resCheck = await client.query<{
    state: string;
    digital_menu_enabled: boolean;
    preorder_enabled: boolean;
  }>(
    `SELECT r.state, rest.digital_menu_enabled, rest.preorder_enabled
     FROM reservations r
     INNER JOIN restaurants rest ON rest.id = r.restaurant_id
     WHERE r.restaurant_id = $1 AND r.id = $2
     FOR UPDATE OF r`,
    [restaurantId, reservationId],
  );
  const row = resCheck.rows[0];
  if (!row) {
    throw new DigitalMenuEngineError(404, "NOT_FOUND", "Réservation introuvable.");
  }
  if (!row.digital_menu_enabled || !row.preorder_enabled) {
    throw new DigitalMenuEngineError(
      409,
      "BUSINESS_RULE",
      "La pré-commande n'est pas activée pour cet établissement.",
    );
  }
  if (row.state !== "pending" && row.state !== "confirmed" && row.state !== "checked_in") {
    throw new DigitalMenuEngineError(
      409,
      "BUSINESS_RULE",
      "La pré-commande ne peut plus être modifiée pour une réservation clôturée ou annulée.",
    );
  }

  // Fusionne les doublons de menuItemId éventuels
  const merged = new Map<string, { quantity: number; guestNote: string | null }>();
  for (const item of body.items) {
    const prev = merged.get(item.menuItemId);
    const note = item.guestNote?.trim() ? item.guestNote.trim().slice(0, 200) : null;
    if (prev) {
      merged.set(item.menuItemId, {
        quantity: Math.min(50, prev.quantity + item.quantity),
        guestNote: note ?? prev.guestNote,
      });
    } else {
      merged.set(item.menuItemId, { quantity: item.quantity, guestNote: note });
    }
  }

  await client.query(
    `DELETE FROM reservation_preorders WHERE restaurant_id = $1 AND reservation_id = $2`,
    [restaurantId, reservationId],
  );

  if (merged.size > 0) {
    const ids = [...merged.keys()];
    const menuRes = await client.query<{
      id: string;
      name_fr: string;
      price_xof: number;
      is_active: boolean;
      is_available: boolean;
    }>(
      `SELECT id, name_fr, price_xof, is_active, is_available
       FROM menu_items
       WHERE restaurant_id = $1 AND id = ANY($2::uuid[])`,
      [restaurantId, ids],
    );
    const byId = new Map(menuRes.rows.map((m) => [m.id, m]));

    for (const [menuItemId, entry] of merged.entries()) {
      const item = byId.get(menuItemId);
      if (!item || !item.is_active) {
        throw new DigitalMenuEngineError(
          400,
          "INVALID_INPUT",
          "Un des plats sélectionnés n'est plus présent à la carte.",
        );
      }
      if (!item.is_available) {
        throw new DigitalMenuEngineError(
          409,
          "BUSINESS_RULE",
          `Le plat « ${item.name_fr} » est momentanément épuisé.`,
        );
      }
      await client.query(
        `INSERT INTO reservation_preorders (
           restaurant_id, reservation_id, menu_item_id, item_name_snapshot,
           unit_price_xof, quantity, guest_note
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          restaurantId,
          reservationId,
          menuItemId,
          item.name_fr,
          Number(item.price_xof),
          entry.quantity,
          entry.guestNote,
        ],
      );
    }
  }

  return loadReservationPreorderSummaryInTx(client, restaurantId, reservationId);
}

/**
 * Construit un résumé compact de la carte digitale en temps réel pour l'Agent IA Concierge WhatsApp
 * (plats disponibles en FCFA, mentions Halal / Végétarien / Signature, et plats épuisés du service).
 */
export async function buildConciergeMenuSummaryInTx(
  client: PoolClient,
  restaurantId: string,
  locale: "fr" | "en",
): Promise<string | null> {
  if (!(await hasDigitalMenuSchemaInTx(client))) return null;

  const restRes = await client.query<{ digital_menu_enabled: boolean }>(
    `SELECT digital_menu_enabled FROM restaurants WHERE id = $1 LIMIT 1`,
    [restaurantId],
  );
  if (!restRes.rows[0]?.digital_menu_enabled) return null;

  const categories = await loadCategoriesWithItemsInTx(client, restaurantId, {
    activeOnly: true,
  });
  const nonEmpty = categories.filter((c) => c.items.length > 0);
  if (nonEmpty.length === 0) return null;

  const isEn = locale === "en";
  const lines: string[] = [];
  const soldOutNames: string[] = [];

  for (const cat of nonEmpty.slice(0, 6)) {
    const catTitle = isEn && cat.nameEn ? cat.nameEn : cat.nameFr;
    const availableItems = cat.items.filter((i) => i.isAvailable);
    for (const out of cat.items.filter((i) => !i.isAvailable)) {
      soldOutNames.push(isEn && out.nameEn ? out.nameEn : out.nameFr);
    }
    if (availableItems.length === 0) continue;

    const formatted = availableItems.slice(0, 6).map((item) => {
      const title = isEn && item.nameEn ? item.nameEn : item.nameFr;
      const price = `${item.priceXof.toLocaleString("fr-FR")} FCFA`;
      const tagBadge =
        item.dietaryTags.length > 0 ? ` [${item.dietaryTags.join(", ")}]` : "";
      return `${title} (${price}${tagBadge})`;
    });
    lines.push(`• ${catTitle}: ${formatted.join(" ; ")}`);
  }

  if (soldOutNames.length > 0) {
    lines.push(
      isEn
        ? `Sold out today: ${soldOutNames.slice(0, 6).join(", ")}`
        : `Épuisés ce service : ${soldOutNames.slice(0, 6).join(", ")}`,
    );
  }

  return lines.length > 0 ? lines.join("\n") : null;
}
