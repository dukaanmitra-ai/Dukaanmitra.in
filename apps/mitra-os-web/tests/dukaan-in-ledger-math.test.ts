import { describe, it, expect } from "vitest";
import { computeShopAnalytics } from "../../dukaan-in-next/src/app/[locale]/dashboard/analytics-helpers";

describe("Dukaan.in Analytics Ledger Math (Zero Double-Counting)", () => {
  it("separates ₹500 credit and ₹500 payment into distinct daily totals without summing them to ₹1,000", () => {
    const now = new Date();
    const fakeTimestamp = { toDate: () => now };

    const ledgerEntries = [
      {
        id: "led_1",
        shop_id: "shop_1",
        customerPhone: "9876543210",
        customerName: "Ramesh",
        amount: 500,
        item: "Chini",
        type: "credit" as const,
        createdAt: fakeTimestamp,
      },
      {
        id: "led_2",
        shop_id: "shop_1",
        customerPhone: "9876543210",
        customerName: "Ramesh",
        amount: 500,
        item: "Cash Jama",
        type: "payment" as const,
        createdAt: fakeTimestamp,
      },
    ];

    const customers = [
      {
        shop_id: "shop_1",
        phone: "9876543210",
        name: "Ramesh",
        visit_count: 2,
        total_spent: 500,
        totalUdhaar: 0,
        last_visit: fakeTimestamp,
      },
    ];

    const result = computeShopAnalytics(ledgerEntries, customers, now);

    expect(result.stats.todayCredit).toBe(500);
    expect(result.stats.todayPayments).toBe(500);
    expect(result.stats.todayRevenue).toBe(500); // Not 1000!
    expect(result.chartData).toHaveLength(1);
    expect(result.chartData[0].credit).toBe(500);
    expect(result.chartData[0].payment).toBe(500);
  });
});
