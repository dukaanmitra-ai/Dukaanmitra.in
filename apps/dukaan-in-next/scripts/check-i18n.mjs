#!/usr/bin/env node
/**
 * CI i18n Parity & Rich-Text Validation Script for apps/dukaan-in-next
 *
 * Checks:
 * 1. Domain namespace parity (common, landing, auth, dashboard) across en, hi, mr.
 * 2. Exact recursive key parity across en, hi, mr (zero missing, zero orphan, zero empty values).
 * 3. Valid rich-text tags (no raw `{span}` / `{br}` placeholders, balanced XML tags) and
 *    identical ICU interpolation variables and XML tag names across locales.
 * 4. Covered UI components use locale-aware routing (`@/i18n/routing`) instead of `next/link`
 *    or `useRouter` from `next/navigation`, and wire `useTranslations` / `getTranslations`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..');
const MESSAGES_DIR = path.join(APP_ROOT, 'messages');

const LOCALES = ['en', 'hi', 'mr'];
const BASE_LOCALE = 'en';
const NAMESPACES = ['common', 'landing', 'auth', 'dashboard'];

const COVERED_TRANSLATED_FILES = [
  'src/components/i18n/locale-switcher.tsx',
  'src/components/security/hold-verification-gate.tsx',
  'src/components/layout/header.tsx',
  'src/components/layout/footer.tsx',
  'src/components/landing/hero.tsx',
  'src/components/landing/whatsapp-simulation.tsx',
  'src/components/landing/bento-features.tsx',
  'src/components/landing/problem-solver.tsx',
  'src/components/landing/munim-flow.tsx',
  'src/components/landing/pricing.tsx',
  'src/components/landing/trust.tsx',
  'src/components/landing/seo-sections.tsx',
  'src/components/landing/cta.tsx',
  'src/app/[locale]/page.tsx',
  'src/app/[locale]/(auth)/login/page.tsx',
  'src/app/[locale]/(auth)/login/login-form.tsx',
  'src/app/[locale]/dashboard/dashboard-guard.tsx',
  'src/app/[locale]/dashboard/page.tsx',
  'src/app/[locale]/dashboard/shop-dashboard.tsx',
  'src/app/[locale]/dashboard/analytics-tab.tsx',
  'src/app/[locale]/dashboard/insights-tab.tsx',
  'src/app/[locale]/dashboard/customers-tab.tsx',
  'src/app/[locale]/dashboard/add-customer-form.tsx',
  'src/app/[locale]/dashboard/ledger-tab.tsx',
  'src/app/[locale]/dashboard/add-ledger-entry-form.tsx',
  'src/app/[locale]/dashboard/quick-add-ledger.tsx',
  'src/app/[locale]/dashboard/automation-tab.tsx',
  'src/app/[locale]/dashboard/shop-details.tsx',
  'src/app/[locale]/dashboard/create-shop-form.tsx',
  'src/app/[locale]/dashboard/whatsapp-onboarding.tsx',
];

const errors = [];

function flattenMessages(obj, prefix = '') {
  const result = new Map();
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      for (const [k, v] of flattenMessages(value, fullKey)) {
        result.set(k, v);
      }
    } else {
      result.set(fullKey, value);
    }
  }
  return result;
}

function extractPlaceholders(str) {
  const matches = str.match(/\{([a-zA-Z0-9_]+)\}/g) || [];
  return [...new Set(matches)].sort();
}

function extractXmlTags(str) {
  const openTags = [];
  const tagCounts = new Map();
  const regex = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)>/g;
  let match;
  let balanced = true;

  while ((match = regex.exec(str)) !== null) {
    const [, isClosing, tagName] = match;
    if (!isClosing) {
      openTags.push(tagName);
      tagCounts.set(tagName, (tagCounts.get(tagName) || 0) + 1);
    } else {
      const last = openTags.pop();
      if (last !== tagName) {
        balanced = false;
      }
    }
  }

  if (openTags.length > 0) {
    balanced = false;
  }

  return {
    balanced,
    tags: [...tagCounts.keys()].sort(),
  };
}

// 1. Validate message catalogs across all locales and namespaces
for (const ns of NAMESPACES) {
  const catalogs = new Map();

  for (const locale of LOCALES) {
    const filePath = path.join(MESSAGES_DIR, locale, `${ns}.json`);
    if (!fs.existsSync(filePath)) {
      errors.push(`Missing catalog file: messages/${locale}/${ns}.json`);
      continue;
    }

    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      catalogs.set(locale, flattenMessages(parsed));
    } catch (err) {
      errors.push(`Invalid JSON in messages/${locale}/${ns}.json: ${err.message}`);
    }
  }

  const baseMap = catalogs.get(BASE_LOCALE);
  if (!baseMap) continue;

  // Check every locale against base locale
  for (const locale of LOCALES) {
    const localeMap = catalogs.get(locale);
    if (!localeMap) continue;

    for (const [key, baseVal] of baseMap.entries()) {
      if (!localeMap.has(key)) {
        errors.push(`[${ns}] Missing key in "${locale}": ${key}`);
        continue;
      }

      const val = localeMap.get(key);
      if (typeof val !== 'string' || val.trim().length === 0) {
        errors.push(`[${ns}] Empty or non-string value in "${locale}" for key: ${key}`);
        continue;
      }

      // Disallow invalid raw rich-text placeholders like {span} or {br}
      if (/\{(span|br|strong|em|b|i)\}/i.test(val)) {
        errors.push(
          `[${ns}] Invalid raw rich-text placeholder in "${locale}" at ${key}: "${val}" (use XML tags like <span>...</span>)`
        );
      }

      // Validate balanced XML tags
      const baseXml = extractXmlTags(String(baseVal));
      const localeXml = extractXmlTags(val);
      if (!localeXml.balanced) {
        errors.push(`[${ns}] Unbalanced XML rich-text tag in "${locale}" at ${key}: "${val}"`);
      }
      if (JSON.stringify(baseXml.tags) !== JSON.stringify(localeXml.tags)) {
        errors.push(
          `[${ns}] XML tag mismatch in "${locale}" at ${key}: expected ${JSON.stringify(
            baseXml.tags
          )}, got ${JSON.stringify(localeXml.tags)}`
        );
      }

      // Validate ICU placeholders match base locale
      const basePlaceholders = extractPlaceholders(String(baseVal));
      const localePlaceholders = extractPlaceholders(val);
      if (JSON.stringify(basePlaceholders) !== JSON.stringify(localePlaceholders)) {
        errors.push(
          `[${ns}] Placeholder mismatch in "${locale}" at ${key}: expected ${JSON.stringify(
            basePlaceholders
          )}, got ${JSON.stringify(localePlaceholders)}`
        );
      }
    }

    // Check for orphan keys not present in base locale
    for (const key of localeMap.keys()) {
      if (!baseMap.has(key)) {
        errors.push(`[${ns}] Orphan key in "${locale}" not present in "${BASE_LOCALE}": ${key}`);
      }
    }
  }
}

// 2. Validate covered UI files wire translations and locale-aware routing
for (const relPath of COVERED_TRANSLATED_FILES) {
  const absPath = path.join(APP_ROOT, relPath);
  if (!fs.existsSync(absPath)) {
    errors.push(`Covered file not found: ${relPath}`);
    continue;
  }

  const content = fs.readFileSync(absPath, 'utf8');

  if (!/\b(useTranslations|getTranslations)\b/.test(content)) {
    errors.push(`Missing useTranslations/getTranslations in covered file: ${relPath}`);
  }

  if (/from\s+['"]next\/link['"]/.test(content)) {
    errors.push(`Non-localized next/link import in ${relPath} (use @/i18n/routing)`);
  }

  if (/import\s*\{[^}]*\buseRouter\b[^}]*\}\s*from\s*['"]next\/navigation['"]/.test(content)) {
    errors.push(`Non-localized useRouter import from next/navigation in ${relPath} (use @/i18n/routing)`);
  }
}

if (errors.length > 0) {
  console.error(`\n❌ i18n parity check failed with ${errors.length} error(s):\n`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  console.error('');
  process.exit(1);
}

console.log(
  `✅ i18n parity check passed: ${NAMESPACES.length} namespaces × ${LOCALES.length} locales, ${COVERED_TRANSLATED_FILES.length} covered UI files verified.`
);
