import { z } from "zod";

const booleanString = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");

export const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    APP_ENV: z.enum(["local", "test", "staging", "production"]).default("local"),
    APP_URL: z.string().url().default("http://localhost:3000"),
    APP_DEFAULT_TIMEZONE: z.string().min(1).default("Africa/Abidjan"),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),

    // Gardes-fous DEC-071 / DEC-076 / DEC-077 : désactivés par défaut
    PRICING_PUBLIC_ENABLED: booleanString,
    REAL_PAYMENTS_ENABLED: booleanString,
    WHATSAPP_ENABLED: booleanString,

    DATABASE_URL_APP: z.string().min(1),
    DATABASE_URL_MIGRATOR: z.string().min(1).optional(),

    BETTER_AUTH_URL: z.string().url().default("http://localhost:3000"),
    BETTER_AUTH_SECRET: z.string().min(32),

    PAYMENT_PROVIDER: z.enum(["fake", "jeko", "paystack"]).default("fake"),
    PAYMENT_PROVIDER_MODE: z.enum(["", "jeko_simulator", "jeko_live"]).default(""),
    JEKO_API_KEY: z.string().min(1).optional(),
    JEKO_API_KEY_ID: z.string().min(1).optional(),
    JEKO_API_BASE_URL: z.string().url().optional(),
    JEKO_STORE_ID: z.string().min(1).optional(),
    JEKO_WEBHOOK_SECRET: z.string().min(1).optional(),
    JEKO_DEFAULT_PAYMENT_METHOD: z.enum(["wave", "orange", "mtn", "moov", "djamo"]).optional(),
    JEKO_AMOUNT_MULTIPLIER: z.enum(["1", "100"]).optional(),
    FNE_ENABLED: booleanString,
    FNE_MODE: z.enum(["disabled", "portal_manual", "dgi_api"]).default("disabled"),
    FNE_API_BASE_URL: z.string().url().optional(),
    FNE_API_KEY: z.string().min(1).optional(),
    FNE_ISSUER_NCC: z
      .string()
      .regex(/^[0-9]{7}[A-Z]$/, "Le NCC DGI doit comporter 7 chiffres suivis d'une lettre majuscule.")
      .optional(),
    FNE_POINT_OF_SALE: z.string().min(1).max(80).optional(),
    FNE_ESTABLISHMENT: z.string().min(1).max(120).optional(),
    FNE_TAX_REGIME: z.enum(["TEE", "RME", "RSI", "RNI"]).default("TEE"),
    EMAIL_PROVIDER: z.enum(["fake", "brevo"]).default("fake"),
    BREVO_API_KEY: z.string().min(1).optional(),
    BREVO_API_BASE_URL: z.string().url().optional(),
    BREVO_SENDER_EMAIL: z.string().email().optional(),
    BREVO_SENDER_NAME: z.string().min(1).max(80).optional(),
    OBJECT_STORAGE_PROVIDER: z.enum(["local", "r2", "s3"]).default("local"),
    R2_BUCKET_BINDING: z.string().min(1).default("ROS_PORTABILITY_BUCKET"),
    LOCAL_OBJECT_STORAGE_DIR: z.string().min(1).default(".local-storage"),
    CRON_SHARED_SECRET: z.string().min(32).optional(),

    REAUTH_FRESHNESS_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    REQUIRE_EMAIL_VERIFICATION: booleanString,
    RATE_LIMIT_ENABLED: z.enum(["true", "false"]).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.APP_ENV === "production" || env.APP_ENV === "staging") {
      if (env.BETTER_AUTH_SECRET.includes("local-only")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["BETTER_AUTH_SECRET"],
          message: "Un secret de développement local est interdit hors local/test.",
        });
      }
      if (env.DATABASE_URL_APP.includes("local_app_dev_only")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["DATABASE_URL_APP"],
          message: "Le mot de passe PostgreSQL local est interdit hors local/test.",
        });
      }
      if (env.PAYMENT_PROVIDER_MODE === "jeko_simulator") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["PAYMENT_PROVIDER_MODE"],
          message: "Le simulateur Jèko est strictement interdit hors local/test.",
        });
      }
      if (env.REAL_PAYMENTS_ENABLED && env.PAYMENT_PROVIDER === "fake") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["PAYMENT_PROVIDER"],
          message: "REAL_PAYMENTS_ENABLED=true exige un fournisseur réel (jeko ou paystack).",
        });
      }
      if (env.REAL_PAYMENTS_ENABLED && env.PAYMENT_PROVIDER === "jeko") {
        if (env.PAYMENT_PROVIDER_MODE !== "jeko_live") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["PAYMENT_PROVIDER_MODE"],
            message: "PAYMENT_PROVIDER_MODE=jeko_live est obligatoire lorsque REAL_PAYMENTS_ENABLED=true avec jeko.",
          });
        }
        if (!env.JEKO_API_KEY?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["JEKO_API_KEY"],
            message: "JEKO_API_KEY est obligatoire lorsque REAL_PAYMENTS_ENABLED=true.",
          });
        }
        if (!env.JEKO_API_KEY_ID?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["JEKO_API_KEY_ID"],
            message: "JEKO_API_KEY_ID est obligatoire lorsque REAL_PAYMENTS_ENABLED=true.",
          });
        }
        if (!env.JEKO_API_BASE_URL?.trim().startsWith("https://")) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["JEKO_API_BASE_URL"],
            message: "JEKO_API_BASE_URL (HTTPS) est obligatoire lorsque REAL_PAYMENTS_ENABLED=true.",
          });
        }
        if (!env.JEKO_STORE_ID?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["JEKO_STORE_ID"],
            message: "JEKO_STORE_ID est obligatoire lorsque REAL_PAYMENTS_ENABLED=true.",
          });
        }
        if (!env.JEKO_WEBHOOK_SECRET?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["JEKO_WEBHOOK_SECRET"],
            message: "JEKO_WEBHOOK_SECRET est obligatoire lorsque REAL_PAYMENTS_ENABLED=true.",
          });
        }
      }
      if (env.FNE_ENABLED && env.FNE_MODE === "dgi_api") {
        if (!env.FNE_API_BASE_URL?.trim().startsWith("https://")) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["FNE_API_BASE_URL"],
            message: "FNE_API_BASE_URL (HTTPS) est obligatoire lorsque FNE_MODE=dgi_api.",
          });
        }
        if (!env.FNE_API_KEY?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["FNE_API_KEY"],
            message: "FNE_API_KEY est obligatoire lorsque FNE_MODE=dgi_api.",
          });
        }
        if (!env.FNE_ISSUER_NCC?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["FNE_ISSUER_NCC"],
            message: "FNE_ISSUER_NCC (8 caractères DGI) est obligatoire lorsque FNE_MODE=dgi_api.",
          });
        }
      }
      if (env.EMAIL_PROVIDER === "brevo") {
        if (!env.BREVO_API_KEY?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["BREVO_API_KEY"],
            message: "BREVO_API_KEY est obligatoire lorsque EMAIL_PROVIDER=brevo.",
          });
        }
        if (!env.BREVO_API_BASE_URL?.trim().startsWith("https://")) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["BREVO_API_BASE_URL"],
            message: "BREVO_API_BASE_URL (HTTPS) est obligatoire lorsque EMAIL_PROVIDER=brevo.",
          });
        }
        if (!env.BREVO_SENDER_EMAIL?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["BREVO_SENDER_EMAIL"],
            message: "BREVO_SENDER_EMAIL est obligatoire lorsque EMAIL_PROVIDER=brevo.",
          });
        }
      }
    }

    if (env.APP_ENV === "local" || env.APP_ENV === "test") {
      if (env.FNE_ENABLED && env.FNE_MODE === "dgi_api") {
        if (!env.FNE_API_BASE_URL?.trim().startsWith("https://")) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["FNE_API_BASE_URL"],
            message: "FNE_API_BASE_URL (HTTPS) est obligatoire lorsque FNE_MODE=dgi_api.",
          });
        }
        if (!env.FNE_API_KEY?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["FNE_API_KEY"],
            message: "FNE_API_KEY est obligatoire lorsque FNE_MODE=dgi_api.",
          });
        }
        if (!env.FNE_ISSUER_NCC?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["FNE_ISSUER_NCC"],
            message: "FNE_ISSUER_NCC (8 caractères DGI) est obligatoire lorsque FNE_MODE=dgi_api.",
          });
        }
      }
      if (env.EMAIL_PROVIDER === "brevo") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["EMAIL_PROVIDER"],
          message: "EMAIL_PROVIDER=brevo est interdit en environnement local/test.",
        });
      }
      if (env.REAL_PAYMENTS_ENABLED) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["REAL_PAYMENTS_ENABLED"],
          message: "Les paiements réels sont interdits en environnement local/test.",
        });
      }
      if (env.PAYMENT_PROVIDER !== "fake") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["PAYMENT_PROVIDER"],
          message: "Seul PAYMENT_PROVIDER=fake est autorisé en local/test.",
        });
      }
      if (env.PAYMENT_PROVIDER_MODE === "jeko_live") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["PAYMENT_PROVIDER_MODE"],
          message: "PAYMENT_PROVIDER_MODE=jeko_live est interdit en local/test.",
        });
      }
      if (env.FNE_MODE === "dgi_api") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["FNE_MODE"],
          message: "FNE_MODE=dgi_api est interdit en environnement local/test.",
        });
      }
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export function parseServerEnv(raw: Record<string, string | undefined>): ServerEnv {
  return serverEnvSchema.parse(raw);
}
