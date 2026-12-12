#!/usr/bin/env node
/**
 * Idempotent GitHub Repository Ruleset & Merge Queue Configuration Script
 *
 * Configures across all five DukaanMitra repositories:
 *   1. Automatic head-branch deletion after pull request merge (`delete_branch_on_merge: true`)
 *   2. Active `main` branch ruleset requiring pull requests, blocking direct pushes/deletions/force-pushes,
 *      requiring repository-specific CI + PR Conflict Check status checks, and enabling GitHub Merge Queue.
 *
 * Usage:
 *   node scripts/configure-github-merge-queue.mjs --dry-run
 *   GH_TOKEN=<admin-token> node scripts/configure-github-merge-queue.mjs --apply
 *   GH_TOKEN=<admin-token> node scripts/configure-github-merge-queue.mjs --apply --repo Dukaanmitra.in
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RULESET_TEMPLATE_PATH = path.resolve(__dirname, "../.github/rulesets/main-merge-queue.json");

const ORG = process.env.GITHUB_ORG || "dukaanmitra-ai";
const REPOSITORIES = [
  {
    name: "Dukaanmitra.in",
    requiredChecks: [
      "Monorepo Test & Verification Suite",
      "Docker & Multi-Service Composition Check",
      "PR Conflict Check",
    ],
  },
  {
    name: "Dukaanmitra-Platform",
    requiredChecks: [
      "Monorepo Test & Verification Suite",
      "Accessibility Verification (Playwright + axe-core)",
      "Docker & Multi-Service Composition Check",
      "PR Conflict Check",
    ],
  },
  {
    name: "Dukaanmitra-MitraOS",
    requiredChecks: [
      "Monorepo Test & Verification Suite",
      "Docker & Multi-Service Composition Check",
      "PR Conflict Check",
    ],
  },
  {
    name: "Dukaanmitra.in_App",
    requiredChecks: ["Build & Typecheck", "PR Conflict Check"],
  },
  {
    name: "whatsapp-gateway",
    requiredChecks: ["Build & Typecheck", "PR Conflict Check"],
  },
];

function parseArgs(argv) {
  const args = { apply: false, repo: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--apply") args.apply = true;
    else if (argv[i] === "--dry-run") args.apply = false;
    else if (argv[i] === "--repo" && argv[i + 1]) {
      args.repo = argv[i + 1];
      i++;
    }
  }
  return args;
}

function buildRulesetPayload(template, requiredChecks) {
  const payload = JSON.parse(JSON.stringify(template));
  const statusRule = payload.rules.find((r) => r.type === "required_status_checks");
  if (statusRule && statusRule.parameters) {
    statusRule.parameters.required_status_checks = requiredChecks.map((context) => ({ context }));
  }
  return payload;
}

async function githubRequest(token, method, endpoint, body) {
  const url = `https://api.github.com${endpoint}`;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`GitHub API ${method} ${endpoint} failed (${res.status}): ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

async function main() {
  const { apply, repo: filterRepo } = parseArgs(process.argv.slice(2));
  const template = JSON.parse(fs.readFileSync(RULESET_TEMPLATE_PATH, "utf8"));
  const targets = filterRepo ? REPOSITORIES.filter((r) => r.name === filterRepo) : REPOSITORIES;

  if (targets.length === 0) {
    console.error(`Unknown repository filter: ${filterRepo}`);
    process.exit(1);
  }

  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (apply && !token) {
    console.error("Error: --apply requires GH_TOKEN or GITHUB_TOKEN with repository admin scope.");
    process.exit(1);
  }

  console.log(`Mode: ${apply ? "APPLY" : "DRY-RUN"} (${targets.length} repositories)`);

  for (const target of targets) {
    const fullRepo = `${ORG}/${target.name}`;
    const rulesetPayload = buildRulesetPayload(template, target.requiredChecks);

    if (!apply) {
      console.log(`\n[DRY-RUN] ${fullRepo}`);
      console.log(`  PATCH /repos/${fullRepo} -> { "delete_branch_on_merge": true }`);
      console.log(`  UPSERT /repos/${fullRepo}/rulesets -> "${rulesetPayload.name}"`);
      console.log(`  Required checks: ${target.requiredChecks.join(", ")}`);
      continue;
    }

    console.log(`\n[APPLY] Configuring ${fullRepo}...`);
    await githubRequest(token, "PATCH", `/repos/${fullRepo}`, {
      delete_branch_on_merge: true,
    });
    console.log("  Enabled delete_branch_on_merge=true");

    const existingRulesets = await githubRequest(token, "GET", `/repos/${fullRepo}/rulesets`);
    const existing = (existingRulesets || []).find((r) => r.name === rulesetPayload.name);
    if (existing) {
      await githubRequest(
        token,
        "PUT",
        `/repos/${fullRepo}/rulesets/${existing.id}`,
        rulesetPayload
      );
      console.log(`  Updated ruleset #${existing.id} ("${rulesetPayload.name}")`);
    } else {
      const created = await githubRequest(
        token,
        "POST",
        `/repos/${fullRepo}/rulesets`,
        rulesetPayload
      );
      console.log(`  Created ruleset #${created.id} ("${rulesetPayload.name}")`);
    }
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
