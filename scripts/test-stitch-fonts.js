#!/usr/bin/env node
/**
 * Unit & integration tests for scripts/optimize-stitch-fonts.js
 * Verifies deduplication, alphabetical icon_names subsetting, dynamic allowlist
 * merging, zero-icon preservation, idempotency, and CI failure on unoptimized HTML.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  buildSubsetUrl,
  extractMaterialSymbolsLinks,
  transformScreenHtml,
  validateScreenHtml,
  run,
} = require("./optimize-stitch-fonts");

let passed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`[FAIL] ${name}: ${err.message}`);
    process.exit(1);
  }
}

console.log("=== Stitch Material Symbols Font Optimizer & CI Gate Tests ===\n");

test("Removes duplicate Material+Symbols+Outlined links and inserts one sorted subsetted link", () => {
  const html = `<!DOCTYPE html><html><head>
    <link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200" rel="stylesheet"/>
    <link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&amp;display=swap" rel="stylesheet"/>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap" rel="stylesheet"/>
  </head><body>
    <span class="material-symbols-outlined">settings</span>
    <span class="material-symbols-outlined text-sm" style="font-variation-settings:'FILL' 1;">account_circle</span>
    <span class="material-symbols-outlined">settings</span>
  </body></html>`;

  const res = transformScreenHtml(html, "sample", { global: [], screens: {} });
  assert.deepStrictEqual(res.icons, ["account_circle", "settings"]);
  const links = extractMaterialSymbolsLinks(res.html);
  assert.strictEqual(links.length, 1);
  assert.strictEqual(
    links[0].href,
    "https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&icon_names=account_circle,settings&display=swap"
  );
  // Preserves non-Material-Symbols Google Fonts links
  assert.ok(res.html.includes("family=Inter:wght@400;600"));

  const validation = validateScreenHtml(res.html, "sample", { global: [], screens: {} });
  assert.deepStrictEqual(validation.errors, []);
});

test("Merges dynamic icon allowlist and script-injected inline icons", () => {
  const html = `<html><head></head><body>
    <span class="material-symbols-outlined">home</span>
    <script>btn.innerHTML = '<span class="material-symbols-outlined animate-spin">sync</span>';</script>
  </body></html>`;
  const allowlist = { global: [], screens: { demo: ["visibility_off", "check"] } };

  const res = transformScreenHtml(html, "demo", allowlist);
  assert.deepStrictEqual(res.icons, ["check", "home", "sync", "visibility_off"]);
  assert.strictEqual(res.subsetUrl, buildSubsetUrl(["check", "home", "sync", "visibility_off"]));
});

test("Leaves screens with zero Material Symbols icons without any Material+Symbols+Outlined link", () => {
  const html = `<html><head>
    <link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&display=swap" rel="stylesheet"/>
  </head><body><canvas id="three"></canvas></body></html>`;

  const res = transformScreenHtml(html, "three.js", { global: ["sync"], screens: {} });
  assert.deepStrictEqual(res.icons, []);
  assert.strictEqual(res.subsetUrl, null);
  assert.strictEqual(extractMaterialSymbolsLinks(res.html).length, 0);

  const validation = validateScreenHtml(res.html, "three.js", { global: ["sync"], screens: {} });
  assert.deepStrictEqual(validation.errors, []);
});

test("Post-processing is idempotent", () => {
  const html = `<html><head>
    <link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&display=swap" rel="stylesheet"/>
  </head><body><span class="material-symbols-outlined">bolt</span></body></html>`;
  const allowlist = { global: [], screens: {} };

  const first = transformScreenHtml(html, "idem", allowlist).html;
  const second = transformScreenHtml(first, "idem", allowlist).html;
  assert.strictEqual(first, second);
});

test("CI check fails when post-processing is reverted (duplicate or unsubsetted links)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stitch-font-test-"));
  try {
    const revertedHtml = `<html><head>
      <link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200" rel="stylesheet"/>
      <link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&display=swap" rel="stylesheet"/>
    </head><body><span class="material-symbols-outlined">storefront</span></body></html>`;
    fs.writeFileSync(path.join(tmpDir, "founder_dashboard.html"), revertedHtml, "utf8");

    const failResult = run({
      mode: "check",
      dir: tmpDir,
      index: null,
      allowlist: null,
      quiet: true,
    });
    assert.strictEqual(failResult.ok, false, "Expected --check to fail on reverted HTML");
    assert.ok(
      failResult.failures.some((f) => f.includes("Material+Symbols+Outlined")),
      "Expected failure message to cite duplicate/unsubsetted link"
    );

    // Now run post-processor and confirm --check passes
    const writeResult = run({
      mode: "write",
      dir: tmpDir,
      index: null,
      allowlist: null,
      quiet: true,
    });
    assert.strictEqual(writeResult.ok, true);

    const passResult = run({
      mode: "check",
      dir: tmpDir,
      index: null,
      allowlist: null,
      quiet: true,
    });
    assert.strictEqual(passResult.ok, true, "Expected --check to pass after optimization");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CI check fails on unsorted icon_names", () => {
  const html = `<html><head>
    <link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&icon_names=zebra,apple&display=swap" rel="stylesheet"/>
  </head><body>
    <span class="material-symbols-outlined">zebra</span>
    <span class="material-symbols-outlined">apple</span>
  </body></html>`;
  const validation = validateScreenHtml(html, "unsorted", { global: [], screens: {} });
  assert.ok(validation.errors.some((e) => e.includes("not sorted alphabetically")));
});

console.log(`\n✅ All ${passed} Stitch font optimizer tests passed!`);
