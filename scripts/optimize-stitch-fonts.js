#!/usr/bin/env node
/**
 * Stitch Screens Material Symbols Optimizer & CI Validator
 *
 * Post-processes Stitch HTML screens to:
 *   1. Remove all existing Material+Symbols+Outlined <link> tags.
 *   2. Scan each screen for icon names inside `.material-symbols-outlined` elements
 *      (including inline HTML templates in <script> blocks) and merge configured
 *      dynamic icon allowlists.
 *   3. If a screen uses >= 1 icon, insert a single subsetted Google Fonts CSS2
 *      <link> tag with alphabetically sorted `icon_names` and `wght,FILL@100..700,0..1`.
 *   4. Leave screens with 0 icons (e.g. three.js.html) without any
 *      Material+Symbols+Outlined stylesheet link.
 *
 * Usage:
 *   node scripts/optimize-stitch-fonts.js [--write | --check] [--dir <path>] [--index <path>] [--allowlist <path>]
 */

"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_SITE_DIR = path.join(ROOT, "apps", "stitch-site");
const DEFAULT_SCREENS_DIR = path.join(DEFAULT_SITE_DIR, "stitch-screens");
const DEFAULT_INDEX_PATH = path.join(DEFAULT_SITE_DIR, "index.html");
const DEFAULT_ALLOWLIST_PATH = path.join(DEFAULT_SITE_DIR, "dynamic-icons.json");

const MS_LINK_REGEX =
  /<link\b[^>]*href\s*=\s*(['"])([^'"]*Material\+Symbols\+Outlined[^'"]*)\1[^>]*\/?>/gi;

const ICON_ELEMENT_REGEX =
  /<[a-zA-Z0-9-]+\b[^>]*class\s*=\s*(['"])[^'"]*\bmaterial-symbols-outlined\b[^'"]*\1[^>]*>\s*([a-z0-9_]+)\s*<\/[a-zA-Z0-9-]+>/gi;

const VALID_ICON_NAME = /^[a-z0-9_]+$/;

function buildSubsetUrl(sortedIcons) {
  return (
    "https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1" +
    `&icon_names=${sortedIcons.join(",")}&display=swap`
  );
}

function buildSubsetLinkTag(sortedIcons) {
  return `<link href="${buildSubsetUrl(sortedIcons)}" rel="stylesheet"/>`;
}

function extractMaterialSymbolsLinks(html) {
  const links = [];
  MS_LINK_REGEX.lastIndex = 0;
  let match;
  while ((match = MS_LINK_REGEX.exec(html)) !== null) {
    links.push({
      tag: match[0],
      href: match[2].replace(/&amp;/g, "&"),
    });
  }
  return links;
}

function loadAllowlist(allowlistPath) {
  if (!allowlistPath || !fs.existsSync(allowlistPath)) {
    return { global: [], screens: {} };
  }
  const parsed = JSON.parse(fs.readFileSync(allowlistPath, "utf8"));
  return {
    global: Array.isArray(parsed._global) ? parsed._global : [],
    screens: parsed.screens && typeof parsed.screens === "object" ? parsed.screens : {},
  };
}

function extractIconNames(html, slug, allowlist) {
  const icons = new Set();
  ICON_ELEMENT_REGEX.lastIndex = 0;
  let match;
  while ((match = ICON_ELEMENT_REGEX.exec(html)) !== null) {
    const icon = match[2].trim();
    if (VALID_ICON_NAME.test(icon)) {
      icons.add(icon);
    }
  }

  // Merge configured dynamic icon allowlist only when the screen uses icons
  // or has an explicit per-screen allowlist entry.
  const screenAllowlist =
    (allowlist.screens && (allowlist.screens[slug] || allowlist.screens[`${slug}.html`])) || [];

  for (const icon of screenAllowlist) {
    if (VALID_ICON_NAME.test(icon)) {
      icons.add(icon);
    }
  }

  if (icons.size > 0 && Array.isArray(allowlist.global)) {
    for (const icon of allowlist.global) {
      if (VALID_ICON_NAME.test(icon)) {
        icons.add(icon);
      }
    }
  }

  return Array.from(icons).sort();
}

function transformScreenHtml(html, slug, allowlist) {
  const sortedIcons = extractIconNames(html, slug, allowlist);
  // Strip all existing Material+Symbols+Outlined <link> tags
  let updated = html.replace(MS_LINK_REGEX, "");

  if (sortedIcons.length > 0) {
    const linkTag = buildSubsetLinkTag(sortedIcons);
    if (/<\/head>/i.test(updated)) {
      updated = updated.replace(/<\/head>/i, `${linkTag}</head>`);
    } else {
      updated = `${linkTag}\n${updated}`;
    }
  }

  return {
    html: updated,
    icons: sortedIcons,
    subsetUrl: sortedIcons.length > 0 ? buildSubsetUrl(sortedIcons) : null,
  };
}

function validateScreenHtml(html, slug, allowlist) {
  const errors = [];
  const expectedIcons = extractIconNames(html, slug, allowlist);
  const links = extractMaterialSymbolsLinks(html);

  if (links.length > 1) {
    errors.push(`Found ${links.length} Material+Symbols+Outlined <link> tags (expected at most 1)`);
  }

  if (expectedIcons.length === 0) {
    if (links.length > 0) {
      errors.push(
        `Screen has 0 Material Symbols icons but still includes ${links.length} Material+Symbols+Outlined link(s)`
      );
    }
    return { errors, expectedIcons, links };
  }

  if (links.length === 0) {
    errors.push(
      `Screen uses ${expectedIcons.length} icons but has no Material+Symbols+Outlined <link> tag`
    );
    return { errors, expectedIcons, links };
  }

  const href = links[0].href;
  if (!href.includes("icon_names=")) {
    errors.push("Material+Symbols+Outlined <link> tag omits icon_names= subsetting parameter");
    return { errors, expectedIcons, links };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(href);
  } catch (err) {
    errors.push(`Invalid Material+Symbols+Outlined URL: ${href}`);
    return { errors, expectedIcons, links };
  }

  const iconNamesParam = parsedUrl.searchParams.get("icon_names");
  if (!iconNamesParam) {
    errors.push("Material+Symbols+Outlined <link> tag has empty icon_names parameter");
    return { errors, expectedIcons, links };
  }

  const actualIcons = iconNamesParam.split(",").filter(Boolean);
  const sortedActual = [...actualIcons].sort();
  if (actualIcons.join(",") !== sortedActual.join(",")) {
    errors.push(
      "icon_names parameter is not sorted alphabetically (required by Google Fonts CSS2)"
    );
  }

  const actualSet = new Set(actualIcons);
  const missing = expectedIcons.filter((ic) => !actualSet.has(ic));
  if (missing.length > 0) {
    errors.push(
      `icon_names is missing ${missing.length} used/allowlisted icon(s): ${missing.join(", ")}`
    );
  }

  const expectedUrl = buildSubsetUrl(expectedIcons);
  if (href !== expectedUrl) {
    errors.push(`Expected canonical subset URL:\n    ${expectedUrl}\n  Got:\n    ${href}`);
  }

  return { errors, expectedIcons, links };
}

function extractIndexedSlugs(indexPath) {
  if (!indexPath || !fs.existsSync(indexPath)) {
    return [];
  }
  const content = fs.readFileSync(indexPath, "utf8");
  const slugs = [];
  const re = /\{\s*slug:\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    slugs.push(m[1]);
  }
  return slugs;
}

function parseArgs(argv) {
  const opts = {
    mode: "write",
    dir: DEFAULT_SCREENS_DIR,
    index: DEFAULT_INDEX_PATH,
    allowlist: DEFAULT_ALLOWLIST_PATH,
    quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") opts.mode = "check";
    else if (arg === "--write") opts.mode = "write";
    else if (arg === "--quiet") opts.quiet = true;
    else if (arg === "--dir" && argv[i + 1]) opts.dir = path.resolve(argv[++i]);
    else if (arg === "--index" && argv[i + 1]) opts.index = path.resolve(argv[++i]);
    else if (arg === "--allowlist" && argv[i + 1]) opts.allowlist = path.resolve(argv[++i]);
  }
  return opts;
}

function run(opts) {
  if (!fs.existsSync(opts.dir)) {
    throw new Error(`Stitch screens directory not found: ${opts.dir}`);
  }

  const allowlist = loadAllowlist(opts.allowlist);
  const files = fs
    .readdirSync(opts.dir)
    .filter((f) => f.endsWith(".html"))
    .sort();

  const indexedSlugs = extractIndexedSlugs(opts.index);
  const failures = [];

  if (indexedSlugs.length > 0) {
    const fileSet = new Set(files);
    for (const slug of indexedSlugs) {
      if (!fileSet.has(`${slug}.html`)) {
        failures.push(`Missing indexed Stitch screen file: ${slug}.html`);
      }
    }
  }

  let updatedCount = 0;
  let subsettedCount = 0;
  let zeroIconCount = 0;

  for (const file of files) {
    const slug = file.replace(/\.html$/, "");
    const filePath = path.join(opts.dir, file);
    const original = fs.readFileSync(filePath, "utf8");

    if (opts.mode === "write") {
      const result = transformScreenHtml(original, slug, allowlist);
      if (result.html !== original) {
        fs.writeFileSync(filePath, result.html, "utf8");
        updatedCount++;
      }
      if (result.icons.length > 0) subsettedCount++;
      else zeroIconCount++;
    } else {
      const { errors, expectedIcons } = validateScreenHtml(original, slug, allowlist);
      if (expectedIcons.length > 0) subsettedCount++;
      else zeroIconCount++;
      if (errors.length > 0) {
        for (const err of errors) {
          failures.push(`${file}: ${err}`);
        }
      }
    }
  }

  if (opts.mode === "write") {
    if (!opts.quiet) {
      console.log(
        `[OK] Processed ${files.length} Stitch screens (${subsettedCount} subsetted, ${zeroIconCount} zero-icon, ${updatedCount} modified).`
      );
    }
    return {
      ok: failures.length === 0,
      total: files.length,
      subsettedCount,
      zeroIconCount,
      updatedCount,
      failures,
    };
  }

  if (failures.length > 0) {
    if (!opts.quiet) {
      console.error(`[FAIL] Stitch font check failed with ${failures.length} issue(s):`);
      for (const f of failures) {
        console.error(`  - ${f}`);
      }
    }
    return { ok: false, total: files.length, subsettedCount, zeroIconCount, failures };
  }

  if (!opts.quiet) {
    console.log(
      `[PASS] All ${files.length} Stitch screens verified: 0 duplicate links, ${subsettedCount} subsetted with sorted icon_names, ${zeroIconCount} zero-icon screen(s) without Material Symbols links.`
    );
  }
  return { ok: true, total: files.length, subsettedCount, zeroIconCount, failures: [] };
}

if (require.main === module) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const res = run(opts);
    process.exit(res.ok ? 0 : 1);
  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  buildSubsetUrl,
  buildSubsetLinkTag,
  extractMaterialSymbolsLinks,
  extractIconNames,
  transformScreenHtml,
  validateScreenHtml,
  run,
};
