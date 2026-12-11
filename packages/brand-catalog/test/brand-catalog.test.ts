import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BRAND,
  PLAN_IDS,
  PAID_PLAN_IDS,
  PLAN_CATALOG,
  PLANS_BY_ID,
  TRIAL_AND_PRICING_POLICY,
  isValidPlanId,
  isPaidPlanId,
  getPlanById,
  getServerPlanCharge,
  formatPlanSummaryLine,
  buildPricingJsonLdOffers,
  MERCHANT_COPY,
  BANNED_JARGON_TOKENS,
} from "../src/index.ts";
import { runCopyAndPlanChecks } from "../scripts/check-copy-and-plans.mjs";

describe("@dukaanmitra/brand-catalog", () => {
  it("exports canonical DukaanMitra brand metadata with D monogram", () => {
    assert.equal(BRAND.monogram, "D");
    assert.equal(BRAND.displayName, "DukaanMitra");
    assert.equal(BRAND.domain, "dukaanmitra.in");
    assert.ok(!BRAND.copyright.includes("JanSunwai"));
    assert.ok(!BRAND.crawlerSummary.includes("JanSunwai"));
  });

  it("defines the three canonical subscription plans with exact INR pricing", () => {
    assert.deepEqual([...PLAN_IDS], ["khata_basic", "merchant_pro", "growth_supply"]);
    assert.deepEqual([...PAID_PLAN_IDS], ["merchant_pro", "growth_supply"]);
    assert.equal(PLAN_CATALOG.length, 3);

    assert.equal(PLANS_BY_ID.khata_basic.name, "Khata Basic");
    assert.equal(PLANS_BY_ID.khata_basic.priceInr, 0);
    assert.equal(PLANS_BY_ID.khata_basic.amountInPaise, 0);
    assert.equal(PLANS_BY_ID.khata_basic.priceDisplay, "Free Forever");

    assert.equal(PLANS_BY_ID.merchant_pro.name, "Merchant Pro");
    assert.equal(PLANS_BY_ID.merchant_pro.priceInr, 299);
    assert.equal(PLANS_BY_ID.merchant_pro.amountInPaise, 29900);
    assert.equal(PLANS_BY_ID.merchant_pro.priceDisplay, "₹299/mo");
    assert.equal(PLANS_BY_ID.merchant_pro.popular, true);

    assert.equal(PLANS_BY_ID.growth_supply.name, "Growth + Supply");
    assert.equal(PLANS_BY_ID.growth_supply.priceInr, 899);
    assert.equal(PLANS_BY_ID.growth_supply.amountInPaise, 89900);
    assert.equal(PLANS_BY_ID.growth_supply.priceDisplay, "₹899/mo");
  });

  it("resolves server-side Razorpay charges strictly by paid planId", () => {
    assert.deepEqual(getServerPlanCharge("merchant_pro"), {
      planId: "merchant_pro",
      name: "Merchant Pro",
      amountInr: 299,
      amountInPaise: 29900,
      currency: "INR",
    });

    assert.deepEqual(getServerPlanCharge("growth_supply"), {
      planId: "growth_supply",
      name: "Growth + Supply",
      amountInr: 899,
      amountInPaise: 89900,
      currency: "INR",
    });

    assert.throws(() => getServerPlanCharge("khata_basic"), /Invalid or non-billable/);
    assert.throws(() => getServerPlanCharge("basic"), /Invalid or non-billable/);
    assert.throws(() => getServerPlanCharge("pro"), /Invalid or non-billable/);
    assert.throws(() => getServerPlanCharge("unknown"), /Invalid or non-billable/);
  });

  it("builds consistent JSON-LD offers, summary line, and pricing policy", () => {
    assert.deepEqual(buildPricingJsonLdOffers(), {
      "@type": "AggregateOffer",
      offerCount: "3",
      lowPrice: "0",
      highPrice: "899",
      priceCurrency: "INR",
    });

    assert.equal(formatPlanSummaryLine(), "Plans (₹0 / ₹299 / ₹899)");
    assert.ok(TRIAL_AND_PRICING_POLICY.includes("Khata Basic"));
    assert.ok(TRIAL_AND_PRICING_POLICY.includes("₹299/mo"));
    assert.ok(TRIAL_AND_PRICING_POLICY.includes("₹899/mo"));
    assert.equal(isValidPlanId("merchant_pro"), true);
    assert.equal(isValidPlanId("legacy_basic"), false);
    assert.equal(isPaidPlanId("khata_basic"), false);
    assert.equal(getPlanById("growth_supply")?.priceInr, 899);
    assert.equal(getPlanById("nope"), undefined);
  });

  it("ensures merchant copy dictionary contains zero banned jargon tokens", () => {
    const serialized = JSON.stringify(MERCHANT_COPY);
    for (const token of BANNED_JARGON_TOKENS) {
      assert.ok(
        !serialized.includes(token),
        `MERCHANT_COPY should not contain banned token "${token}"`,
      );
    }
  });

  it("passes repository-wide merchant UI jargon and plan ID parity checks", () => {
    const { checkedFiles, violations } = runCopyAndPlanChecks();
    assert.ok(checkedFiles > 0, "Expected merchant UI files to be scanned");
    assert.deepEqual(violations, []);
  });
});
