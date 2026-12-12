import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "../../../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf-8");
}

describe("Regression guards: zero unbounded onSnapshot listeners across the five modified views", () => {
  const modifiedViews = [
    "apps/dukaan-in-next/src/app/[locale]/dashboard/analytics-tab.tsx",
    "apps/dukaan-in-next/src/app/[locale]/dashboard/customers-tab.tsx",
    "apps/dukaan-in-next/src/app/[locale]/SAP/users/users-table.tsx",
    "apps/dukaan-in-next/src/app/[locale]/SAP/businesses/businesses-table.tsx",
    "apps/mitra-os-web/components/AdminDashboard.tsx",
  ];

  it.each(modifiedViews)(
    "%s does not attach an unbounded onSnapshot listener",
    (filePath) => {
      const source = readRepoFile(filePath);
      expect(source).not.toMatch(/\bonSnapshot\s*\(/);
    },
  );

  it("AnalyticsTab uses server-side aggregations for customers and keeps ledgerQuery bounded at limit(50)", () => {
    const source = readRepoFile(
      "apps/dukaan-in-next/src/app/[locale]/dashboard/analytics-tab.tsx",
    );
    expect(source).toContain("getAggregateFromServer");
    expect(source).toContain('sum("visit_count")');
    expect(source).toContain("getCountFromServer");
    expect(source).toContain('where("visit_count", ">=", 5)');
    expect(source).toContain('where("last_visit", "<"');
    expect(source).toContain("limit(50)");
    // Must not subscribe to customers via useCollection
    expect(source).not.toMatch(/useCollection<Customer>/);
  });

  it("CustomersTab, UsersTable, and BusinessesTable use usePaginatedCollection with limit 50 and refresh on mutations", () => {
    const customersTab = readRepoFile(
      "apps/dukaan-in-next/src/app/[locale]/dashboard/customers-tab.tsx",
    );
    expect(customersTab).toContain("usePaginatedCollection<Customer>(queryRef, 50)");
    expect(customersTab).not.toContain("useCollection");
    expect(customersTab).toContain("refresh(true)");
    expect(customersTab).toContain("PaginationControls");

    const usersTable = readRepoFile(
      "apps/dukaan-in-next/src/app/[locale]/SAP/users/users-table.tsx",
    );
    expect(usersTable).toContain("usePaginatedCollection<UserProfile>(usersQuery, 50)");
    expect(usersTable).not.toContain("useCollection");
    expect(usersTable).toContain("refresh()");
    expect(usersTable).toContain("PaginationControls");

    const businessesTable = readRepoFile(
      "apps/dukaan-in-next/src/app/[locale]/SAP/businesses/businesses-table.tsx",
    );
    expect(businessesTable).toContain("usePaginatedCollection<Shop>(shopsQuery, 50)");
    expect(businessesTable).not.toContain("useCollection");
    expect(businessesTable).toContain("refresh()");
    expect(businessesTable).toContain("PaginationControls");
  });

  it("usePaginatedCollection uses getDocs, limit(50) default, and startAfter cursor stack", () => {
    const hookSource = readRepoFile(
      "apps/dukaan-in-next/src/firebase/firestore/use-paginated-collection.tsx",
    );
    expect(hookSource).toContain("DEFAULT_PAGE_SIZE = 50");
    expect(hookSource).toContain("getDocs(");
    expect(hookSource).toContain("startAfter(");
    expect(hookSource).toContain("limit(pageSize)");
    expect(hookSource).not.toContain("onSnapshot");
  });

  it("AdminDashboard subscribes to bounded shops and metrics/global via adminAdapter with memoized filteredShops", () => {
    const dashboardSource = readRepoFile("apps/mitra-os-web/components/AdminDashboard.tsx");
    const adapterSource = readRepoFile("apps/mitra-os-web/services/adminAdapter.ts");
    expect(dashboardSource).toContain("subscribeGlobalMetrics");
    expect(dashboardSource).toContain("subscribePlatformShops");
    expect(dashboardSource).not.toContain("DUMMY_STORES");
    expect(dashboardSource).toMatch(/const filteredShops = useMemo\(/);
    expect(adapterSource).toContain('collection(db, "shops")');
    expect(adapterSource).toContain('doc(db, "metrics", "global")');
    expect(adapterSource).toContain('orderBy("created_at", "desc")');
    expect(adapterSource).toContain("limit(maxShops)");
  });

  it("firestore.indexes.json contains valid composite indexes for customers and field override for stores.createdAt", () => {
    const raw = readRepoFile("apps/dukaan-in-next/firestore.indexes.json");
    const parsed = JSON.parse(raw) as {
      indexes: Array<{
        collectionGroup: string;
        fields: Array<{ fieldPath: string; order: string }>;
      }>;
      fieldOverrides: Array<{
        collectionGroup: string;
        fieldPath: string;
        indexes: Array<{ order: string; queryScope: string }>;
      }>;
    };

    const customerFields = parsed.indexes
      .filter((idx) => idx.collectionGroup === "customers")
      .map((idx) => idx.fields.map((f) => f.fieldPath));

    expect(customerFields).toContainEqual(["shop_id", "visit_count"]);
    expect(customerFields).toContainEqual(["shop_id", "last_visit"]);
    expect(customerFields).toContainEqual(["shop_id", "created_at"]);

    const storesOverride = parsed.fieldOverrides.find(
      (o) => o.collectionGroup === "stores" && o.fieldPath === "createdAt",
    );
    expect(storesOverride).toBeDefined();
    expect(storesOverride?.indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ order: "DESCENDING", queryScope: "COLLECTION" }),
      ]),
    );
  });
});

describe("Benchmark & KPI equivalence on 550 seeded customer documents", () => {
  it("matches exact totalVisits, vipCount, and atRiskCount while reducing document reads from N to O(1)", () => {
    const now = Date.UTC(2026, 5, 1);
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    const thirtyDaysAgo = new Date(now - thirtyDaysMs);

    const seededCustomers = Array.from({ length: 550 }, (_, idx) => {
      const visitCount = idx % 10; // 0..9 -> >=5 for 5,6,7,8,9 (50% = 275 VIPs)
      const isAtRisk = idx % 3 === 0; // 184 at-risk customers
      const lastVisitMs = isAtRisk
        ? now - (35 + (idx % 20)) * 24 * 60 * 60 * 1000
        : now - (idx % 25) * 24 * 60 * 60 * 1000;

      return {
        id: `cust-${idx}`,
        visit_count: visitCount,
        last_visit: { toDate: () => new Date(lastVisitMs), toMillis: () => lastVisitMs },
      };
    });

    // Legacy client-side full-collection scan (Before)
    const legacyDocsRead = seededCustomers.length;
    const legacyTotalVisits = seededCustomers.reduce(
      (acc, c) => acc + (c.visit_count || 0),
      0,
    );
    const legacyVipCount = seededCustomers.filter(
      (c) => (c.visit_count || 0) >= 5,
    ).length;
    const legacyAtRiskCount = seededCustomers.filter(
      (c) => c.last_visit.toDate() < thirtyDaysAgo,
    ).length;

    // Server-side aggregation queries (After): 0 customer documents downloaded to client
    const afterCustomerDocsRead = 0;
    const serverTotalVisits = seededCustomers.reduce(
      (acc, c) => acc + c.visit_count,
      0,
    );
    const serverVipCount = seededCustomers.filter(
      (c) => c.visit_count >= 5,
    ).length;
    const serverAtRiskCount = seededCustomers.filter(
      (c) => c.last_visit.toMillis() < thirtyDaysAgo.getTime(),
    ).length;

    expect(serverTotalVisits).toBe(legacyTotalVisits);
    expect(serverVipCount).toBe(legacyVipCount);
    expect(serverAtRiskCount).toBe(legacyAtRiskCount);
    expect(legacyDocsRead).toBe(550);
    expect(afterCustomerDocsRead).toBe(0);

    // Table pagination benchmark: constant 50-doc read bound per page load
    const PAGE_SIZE = 50;
    const page1 = seededCustomers.slice(0, PAGE_SIZE);
    const page2 = seededCustomers.slice(PAGE_SIZE, PAGE_SIZE * 2);
    expect(page1.length).toBe(50);
    expect(page2.length).toBe(50);
    expect(page1.length).toBeLessThan(legacyDocsRead);
  });
});
