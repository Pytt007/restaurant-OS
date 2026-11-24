import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * ==============================================================================
 * Restaurant OS — Schéma PostgreSQL L01 (Authentification Better Auth + Tenants)
 * Références : 03_Dictionnaire_PostgreSQL.md §A, DEC-013, DEC-016, DEC-064, DEC-066
 * Note : les tables L02 (roles personnalisés, invitations, ownership_transfers)
 *        ne sont PAS créées dans L01.
 * ==============================================================================
 */

// --- 1. Tables Better Auth (version 1.7 + plugin twoFactor) ---

export const authUser = pgTable("auth_user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
});

export const authSession = pgTable(
  "auth_session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
  },
  (table) => [index("auth_session_user_id_idx").on(table.userId)],
);

export const authAccount = pgTable(
  "auth_account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("auth_account_user_id_idx").on(table.userId)],
);

export const authVerification = pgTable(
  "auth_verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [index("auth_verification_identifier_idx").on(table.identifier)],
);

export const authTwoFactor = pgTable(
  "auth_two_factor",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    verified: boolean("verified").notNull().default(true),
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (table) => [
    index("auth_two_factor_user_id_idx").on(table.userId),
    index("auth_two_factor_secret_idx").on(table.secret),
  ],
);

/** Mapping exact attendu par `drizzleAdapter(db, { provider: "pg", schema: betterAuthDrizzleSchema })`. */
export const betterAuthDrizzleSchema = {
  user: authUser,
  session: authSession,
  account: authAccount,
  verification: authVerification,
  twoFactor: authTwoFactor,
};

// --- 2. Tables Tenants & Identité L01 (protégées par FORCE ROW LEVEL SECURITY) ---

export const organizations = pgTable("organizations", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  /** Contrôle atomique d'un seul essai Pro automatique par organisation (DEC-016). */
  trialClaimedAt: timestamp("trial_claimed_at", { withTimezone: true }),
  status: text("status").notNull().default("active"),
  createdByUserId: text("created_by_user_id")
    .notNull()
    .references(() => authUser.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const restaurants = pgTable(
  "restaurants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    timezone: text("timezone").notNull().default("Africa/Abidjan"),
    /** Plan applicable pour les quotas de sièges et rôles personnalisés (synchronisé par L07). */
    currentPlanCode: text("current_plan_code").notNull().default("pro"),
    /** draft tant que non configuré/activé (DEC-013 : essai démarre uniquement à l'activation). */
    status: text("status").notNull().default("draft"),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    primaryOwnerUserId: text("primary_owner_user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("restaurants_slug_unique").on(table.slug),
    index("restaurants_org_id_idx").on(table.organizationId),
    index("restaurants_owner_idx").on(table.primaryOwnerUserId),
  ],
);

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "restrict" }),
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "restrict" }),
    roleCode: text("role_code").notNull().default("owner"),
    roleId: uuid("role_id").notNull(),
    status: text("status").notNull().default("active"),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    leftAt: timestamp("left_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("memberships_restaurant_user_unique").on(table.restaurantId, table.userId),
    index("memberships_user_active_idx").on(table.userId, table.status),
  ],
);

export const userActiveContexts = pgTable(
  "user_active_contexts",
  {
    sessionId: text("session_id")
      .primaryKey()
      .references(() => authSession.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    activeRestaurantId: uuid("active_restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("user_active_contexts_user_idx").on(table.userId)],
);

/** Journal d'événements sécurité append-only (aucun secret, métadonnées expurgées). */
export const securityEvents = pgTable(
  "security_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    restaurantId: uuid("restaurant_id").references(() => restaurants.id, { onDelete: "restrict" }),
    userId: text("user_id").references(() => authUser.id, { onDelete: "set null" }),
    eventType: text("event_type").notNull(),
    riskLevel: text("risk_level").notNull().default("low"),
    outcome: text("outcome").notNull(),
    metadataRedacted: jsonb("metadata_redacted").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("security_events_restaurant_created_idx").on(table.restaurantId, table.createdAt),
    index("security_events_user_created_idx").on(table.userId, table.createdAt),
  ],
);
