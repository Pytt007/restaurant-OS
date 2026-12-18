import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/.next/**",
      "**/.turbo/**",
      "**/.wrangler/**",
      "**/dist/**",
      "**/coverage/**",
      "**/next-env.d.ts",
      "**/.expo/**",
      "**/web-build/**",
      "apps/mobile/android/**",
      "apps/mobile/ios/**",
      "apps/mobile/dist-check/**",
      "Restaurant_OS_PreDeveloppement_V4_2/**",
      "Restaurant_OS_ClickUp_UX_Design_System_V0_4/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": ["error", { prefer: "type-imports" }],
      "no-console": ["warn", { allow: ["warn", "error"] }],
    },
  },
  // Frontière architecturale : packages/domain ne doit jamais dépendre de Next.js, DB ou UI
  {
    files: ["packages/domain/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["next/*", "react", "react-*", "@ros/db", "@ros/db/*", "@ros/ui", "@ros/ui/*"],
              message:
                "packages/domain doit rester 100 % pur métier (aucune dépendance UI, Next.js ou DB).",
            },
          ],
        },
      ],
    },
  },
  // Frontière architecturale : packages/ui ne doit jamais importer DB, providers serveur ou secrets
  {
    files: ["packages/ui/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@ros/db", "@ros/db/*", "@ros/providers", "@ros/providers/*", "pg", "drizzle-orm"],
              message:
                "packages/ui ne peut pas importer de code base de données ou de providers serveur.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["scripts/**/*.mjs"],
    rules: {
      "no-console": "off",
    },
  },
  {
    files: ["apps/mobile/metro.config.js"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
);
