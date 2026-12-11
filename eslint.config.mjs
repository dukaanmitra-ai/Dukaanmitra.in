import js from "@eslint/js";
import tsPlugin from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
import globals from "globals";

export default [
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/coverage/**",
      "**/.next/**",
      "apps/mitra-os-web/**",
      "apps/dukaan-in-next/**",
      "apps/ai-services/**",
      "packages/agent-mesh/**",
      "sdks/agent-development-kit/**",
      "android/**",
    ],
  },
  {
    files: [
      "apps/core-engine/**/*.{js,mjs,cjs}",
      "apps/whatsapp-gateway/**/*.{js,mjs,cjs}",
      "packages/enterprise-agents/**/*.{js,mjs,cjs}",
      "sdks/dukaan-mitra-sdk/**/*.{js,mjs,cjs}",
    ],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        ...globals.node,
      },
    },
  },
  {
    files: [
      "apps/core-engine/**/*.ts",
      "apps/whatsapp-gateway/**/*.ts",
      "packages/enterprise-agents/**/*.ts",
      "sdks/dukaan-mitra-sdk/**/*.ts",
    ],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        ...globals.node,
      },
    },
    plugins: {
      "@typescript-eslint": tsPlugin,
    },
    rules: {
      ...js.configs.recommended.rules,
      ...tsPlugin.configs.recommended.rules,
      "no-undef": "off",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
];
