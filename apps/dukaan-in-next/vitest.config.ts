import { createRequire } from "module";
import path from "path";
import { defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);
const rtlEntry = require.resolve("@testing-library/react");
const rtlRequire = createRequire(rtlEntry);
const reactDir = path.dirname(rtlRequire.resolve("react/package.json"));
const reactDomDir = path.dirname(rtlRequire.resolve("react-dom/package.json"));

export default defineConfig({
  esbuild: {
    jsx: "automatic",
  },
  test: {
    globals: true,
    environment: "jsdom",
    include: ["src/app/[locale]/dashboard/__tests__/**/*.test.{ts,tsx}"],
    server: {
      deps: {
        inline: ["lucide-react"],
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      react: reactDir,
      "react-dom": reactDomDir,
    },
  },
});
