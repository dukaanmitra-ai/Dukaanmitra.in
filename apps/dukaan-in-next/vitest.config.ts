import { createRequire } from "module";
import path from "path";
import { defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);

function resolveTestingLibraryAliases(): Record<string, string> | null {
  try {
    const rtlEntry = require.resolve("@testing-library/react");
    require.resolve("jsdom");
    const rtlRequire = createRequire(rtlEntry);
    const reactDir = path.dirname(rtlRequire.resolve("react/package.json"));
    const reactDomDir = path.dirname(rtlRequire.resolve("react-dom/package.json"));
    return {
      react: reactDir,
      "react-dom": reactDomDir,
    };
  } catch {
    return null;
  }
}

const testingLibraryAliases = resolveTestingLibraryAliases();
const hasTestingLibrary = testingLibraryAliases !== null;

export default defineConfig({
  esbuild: {
    jsx: "automatic",
  },
  test: {
    globals: true,
    environment: "node",
    ...(hasTestingLibrary
      ? { environmentMatchGlobs: [["src/**/*.test.tsx", "jsdom"]] }
      : {}),
    include: hasTestingLibrary
      ? ["src/**/*.test.{ts,tsx}", "src/**/*.spec.{ts,tsx}"]
      : ["src/**/*.test.ts", "src/**/*.spec.ts"],
    exclude: [
      "src/app/api/cron/self-healing/route.test.ts",
      "src/lib/__tests__/subscriptions-metrics.test.ts",
    ],
    server: {
      deps: {
        inline: ["lucide-react"],
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      ...(testingLibraryAliases ?? {}),
    },
  },
});
