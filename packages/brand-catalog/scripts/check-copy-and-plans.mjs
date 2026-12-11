#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PKG_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(PKG_ROOT, "../..");

function extractStringArrayFromTs(filePath, constName) {
  const source = fs.readFileSync(filePath, "utf8");
  const match = source.match(
    new RegExp(`export const ${constName}[^=]*=\\s*\\[([\\s\\S]*?)\\]\\s*as const`),
  );
  if (!match) {
    throw new Error(`Could not find ${constName} in ${filePath}`);
  }
  const literals = [];
  const regex = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g;
  let item;
  while ((item = regex.exec(match[1])) !== null) {
    literals.push(item[1] ?? item[2]);
  }
  return literals;
}

const VALID_PLAN_IDS = new Set(
  extractStringArrayFromTs(path.join(PKG_ROOT, "src/pricing.ts"), "PLAN_IDS"),
);
const PAID_PLAN_IDS = new Set(
  extractStringArrayFromTs(path.join(PKG_ROOT, "src/pricing.ts"), "PAID_PLAN_IDS"),
);
const BANNED_TOKENS = extractStringArrayFromTs(
  path.join(PKG_ROOT, "src/copy.ts"),
  "BANNED_JARGON_TOKENS",
);

const MERCHANT_UI_TARGETS = [
  "apps/mitra-os-web/App.tsx",
  "apps/mitra-os-web/constants.ts",
  "apps/mitra-os-web/components",
  "apps/dukaan-in-next/src/components",
  "apps/dukaan-in-next/src/app",
];

const EXCLUDED_PATH_FRAGMENTS = [
  "DukaanMitraEngineeringBible",
  "AiEngineeringEcosystem",
  "/admin/",
  "AdminDashboard",
  "node_modules",
  ".next",
  "/dist/",
];

function collectFiles(targetRelPath) {
  const fullPath = path.join(REPO_ROOT, targetRelPath);
  if (!fs.existsSync(fullPath)) return [];
  const stat = fs.statSync(fullPath);
  if (stat.isFile()) return [fullPath];

  const results = [];
  for (const entry of fs.readdirSync(fullPath, { withFileTypes: true })) {
    const child = path.join(fullPath, entry.name);
    if (EXCLUDED_PATH_FRAGMENTS.some((frag) => child.includes(frag))) {
      continue;
    }
    if (entry.isDirectory()) {
      results.push(...collectFiles(path.relative(REPO_ROOT, child)));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
      results.push(child);
    }
  }
  return results;
}

export function runCopyAndPlanChecks() {
  const violations = [];
  const files = MERCHANT_UI_TARGETS.flatMap(collectFiles);

  for (const file of files) {
    const relPath = path.relative(REPO_ROOT, file);
    if (EXCLUDED_PATH_FRAGMENTS.some((frag) => relPath.includes(frag))) {
      continue;
    }
    const content = fs.readFileSync(file, "utf8");
    const lines = content.split(/\r?\n/);

    // 1. Check banned engineering jargon tokens
    for (const token of BANNED_TOKENS) {
      lines.forEach((line, idx) => {
        if (line.includes(token)) {
          violations.push({
            type: "banned-jargon",
            file: relPath,
            line: idx + 1,
            detail: `Found banned token "${token}"`,
          });
        }
      });
    }

    // 2. Check literal planId values in JSX/TS calls
    const planIdRegex = /\bplanId\s*[:=]\s*["']([^"']+)["']/g;
    let match;
    while ((match = planIdRegex.exec(content)) !== null) {
      const literalId = match[1];
      if (!VALID_PLAN_IDS.has(literalId)) {
        const lineNum = content.slice(0, match.index).split(/\r?\n/).length;
        violations.push({
          type: "invalid-plan-id",
          file: relPath,
          line: lineNum,
          detail: `Referenced unknown planId "${literalId}". Valid IDs: ${[...VALID_PLAN_IDS].join(", ")}`,
        });
      }
    }

    // 3. Ensure RazorpayCheckoutButton never receives a free planId literal
    const checkoutPlanRegex =
      /RazorpayCheckoutButton[\s\S]{0,200}?planId\s*=\s*["']([^"']+)["']/g;
    while ((match = checkoutPlanRegex.exec(content)) !== null) {
      const literalId = match[1];
      if (!PAID_PLAN_IDS.has(literalId)) {
        const lineNum = content.slice(0, match.index).split(/\r?\n/).length;
        violations.push({
          type: "non-paid-checkout-plan",
          file: relPath,
          line: lineNum,
          detail: `RazorpayCheckoutButton cannot use non-billable planId "${literalId}"`,
        });
      }
    }
  }

  return { checkedFiles: files.length, violations };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const { checkedFiles, violations } = runCopyAndPlanChecks();
  if (violations.length > 0) {
    console.error(
      `❌ Brand/copy/plan check failed with ${violations.length} violation(s) across ${checkedFiles} files:`,
    );
    for (const v of violations) {
      console.error(`  - [${v.type}] ${v.file}:${v.line} — ${v.detail}`);
    }
    process.exit(1);
  }
  console.log(
    `✅ Brand/copy/plan check passed (${checkedFiles} merchant UI files checked, 0 violations).`,
  );
}
