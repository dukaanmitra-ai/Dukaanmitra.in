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
    server: {
      deps: {
        inline: ["lucide-react"],
      },
    },
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: ["src/**/*.test.ts", "src/**/*.spec.ts"],
          exclude: [
            "src/app/api/cron/self-healing/route.test.ts",
            "src/lib/__tests__/subscriptions-metrics.test.ts",
          ],
        },
      },
      ...(hasTestingLibrary
        ? [
            {
              extends: true,
              test: {
                name: "jsdom",
                environment: "jsdom",
                include: ["src/**/*.test.tsx", "src/**/*.spec.tsx"],
              },
            },
          ]
        : []),
    ],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      ...(testingLibraryAliases ?? {}),
    },
  },
});
