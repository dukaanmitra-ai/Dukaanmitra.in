import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

interface MockStoreDoc {
  id: string;
  name: string;
  ownerUid: string;
  whatsappNumber: string;
  totalSales: number;
  totalUdhaar: number;
  createdAt: { toMillis: () => number };
}

interface MockConstraint {
  type: string;
  field?: string;
  direction?: string;
  value?: number;
  cursor?: { id: string };
}

interface MockQuery {
  type: string;
  ref: unknown;
  constraints?: MockConstraint[];
}

const mockState = {
  stores: [] as MockStoreDoc[],
  getDocsCalls: [] as Array<{
    constraints: MockConstraint[];
    returnedCount: number;
  }>,
  onSnapshotCalled: false,
  aggregateCalls: [] as Record<string, unknown>[],
};

vi.mock("../../firebase", () => ({
  db: { __mockDb: true },
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="recharts-container">{children}</div>
  ),
  BarChart: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="bar-chart">{children}</div>
  ),
  Bar: () => null,
  Tooltip: () => null,
}));

vi.mock("firebase/firestore", () => {
  const collection = vi.fn((_db: unknown, path: string) => ({
    type: "collection",
    path,
  }));
  const orderBy = vi.fn((field: string, direction: string): MockConstraint => ({
    type: "orderBy",
    field,
    direction,
  }));
  const limit = vi.fn((n: number): MockConstraint => ({ type: "limit", value: n }));
  const startAfter = vi.fn((cursor: { id: string }): MockConstraint => ({
    type: "startAfter",
    cursor,
  }));
  const query = vi.fn(
    (ref: unknown, ...constraints: MockConstraint[]): MockQuery => ({
      type: "query",
      ref,
      constraints,
    }),
  );
  const count = vi.fn(() => ({ type: "count" }));
  const sum = vi.fn((field: string) => ({ type: "sum", field }));

  const onSnapshot = vi.fn(() => {
    mockState.onSnapshotCalled = true;
    return () => {};
  });

  const getDocs = vi.fn(async (q: MockQuery) => {
    const constraints = q.constraints || [];
    const orderConstraint = constraints.find((c) => c.type === "orderBy");
    const limitConstraint = constraints.find((c) => c.type === "limit");
    const startAfterConstraint = constraints.find(
      (c) => c.type === "startAfter",
    );

    const ordered = [...mockState.stores];
    if (orderConstraint?.field === "createdAt") {
      ordered.sort((a, b) =>
        orderConstraint.direction === "desc"
          ? b.createdAt.toMillis() - a.createdAt.toMillis()
          : a.createdAt.toMillis() - b.createdAt.toMillis(),
      );
    }

    let startIdx = 0;
    if (startAfterConstraint?.cursor) {
      const idx = ordered.findIndex(
        (d) => d.id === startAfterConstraint.cursor?.id,
      );
      startIdx = idx >= 0 ? idx + 1 : ordered.length;
    }

    const pageSize = limitConstraint?.value ?? ordered.length;
    const slice = ordered.slice(startIdx, startIdx + pageSize);

    mockState.getDocsCalls.push({
      constraints,
      returnedCount: slice.length,
    });

    return {
      docs: slice.map((item) => ({
        id: item.id,
        data: () => ({
          name: item.name,
          ownerUid: item.ownerUid,
          whatsappNumber: item.whatsappNumber,
          totalSales: item.totalSales,
          totalUdhaar: item.totalUdhaar,
          createdAt: item.createdAt,
        }),
      })),
    };
  });

  const getAggregateFromServer = vi.fn(
    async (_ref: unknown, spec: Record<string, unknown>) => {
      mockState.aggregateCalls.push(spec);
      const totalStores = mockState.stores.length;
      const totalSales = mockState.stores.reduce(
        (acc, s) => acc + (s.totalSales || 0),
        0,
      );
      const totalUdhaar = mockState.stores.reduce(
        (acc, s) => acc + (s.totalUdhaar || 0),
        0,
      );
      return {
        data: () => ({
          totalStores,
          totalSales,
          totalUdhaar,
        }),
      };
    },
  );

  return {
    collection,
    query,
    orderBy,
    limit,
    startAfter,
    getDocs,
    onSnapshot,
    getAggregateFromServer,
    count,
    sum,
  };
});

import { AdminDashboard } from "../AdminDashboard";

function createSeededStores(total: number): MockStoreDoc[] {
  const baseTime = Date.UTC(2026, 0, 1);
  return Array.from({ length: total }, (_, idx) => {
    const num = idx + 1;
    return {
      id: `store-${num}`,
      name: `Store ${String(num).padStart(3, "0")}`,
      ownerUid: `owner-${num}`,
      whatsappNumber: `+91 98765 ${String(num).padStart(5, "0")}`,
      totalSales: num * 100,
      totalUdhaar: num * 10,
      createdAt: { toMillis: () => baseTime + num * 1000 },
    };
  });
}

describe("AdminDashboard cursor pagination and server-side KPI aggregations", () => {
  beforeEach(() => {
    mockState.stores = [];
    mockState.getDocsCalls = [];
    mockState.onSnapshotCalled = false;
    mockState.aggregateCalls = [];
  });

  it("reads at most 50 documents per page from 550 seeded stores and displays server-aggregated KPIs", async () => {
    mockState.stores = createSeededStores(550);

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByText("Store 550")).toBeInTheDocument();
    });

    // Zero unbounded onSnapshot listeners
    expect(mockState.onSnapshotCalled).toBe(false);

    // Exactly 1 page read bounded to 50 documents ordered by createdAt desc
    expect(mockState.getDocsCalls).toHaveLength(1);
    expect(mockState.getDocsCalls[0].returnedCount).toBe(50);
    expect(mockState.getDocsCalls[0].constraints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "orderBy",
          field: "createdAt",
          direction: "desc",
        }),
        expect.objectContaining({ type: "limit", value: 50 }),
      ]),
    );

    // Server-side KPI aggregations reflect all 550 stores
    expect(mockState.aggregateCalls).toHaveLength(1);
    expect(screen.getByText("550")).toBeInTheDocument();
    // Sum of 1..550 = 151525 => totalSales = 15,152,500
    expect(
      screen.getByText(`₹${(15152500).toLocaleString()}`),
    ).toBeInTheDocument();
    // Store 501 is the 50th item on page 1; Store 500 should not be loaded yet
    expect(screen.getByText("Store 501")).toBeInTheDocument();
    expect(screen.queryByText("Store 500")).not.toBeInTheDocument();

    // Previous button disabled on page 1, Next enabled
    const prevBtn = screen.getByRole("button", { name: /previous/i });
    const nextBtn = screen.getByRole("button", { name: /next/i });
    expect(prevBtn).toBeDisabled();
    expect(nextBtn).toBeEnabled();

    // Navigate to Page 2
    fireEvent.click(nextBtn);
    await waitFor(() => {
      expect(screen.getByText("Store 500")).toBeInTheDocument();
    });
    expect(mockState.getDocsCalls).toHaveLength(2);
    expect(mockState.getDocsCalls[1].returnedCount).toBe(50);
    expect(mockState.getDocsCalls[1].constraints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "startAfter" }),
        expect.objectContaining({ type: "limit", value: 50 }),
      ]),
    );
    expect(prevBtn).toBeEnabled();

    // Navigate back to Page 1
    fireEvent.click(prevBtn);
    await waitFor(() => {
      expect(screen.getByText("Store 550")).toBeInTheDocument();
    });
    expect(prevBtn).toBeDisabled();
  });

  it("filters active page without triggering additional Firestore reads on search input", async () => {
    mockState.stores = createSeededStores(120);

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByText("Store 120")).toBeInTheDocument();
    });

    const initialReads = mockState.getDocsCalls.length;
    const searchInput = screen.getByPlaceholderText("Search stores...");
    fireEvent.change(searchInput, { target: { value: "Store 119" } });

    expect(screen.getByText("Store 119")).toBeInTheDocument();
    expect(screen.queryByText("Store 120")).not.toBeInTheDocument();
    expect(mockState.getDocsCalls.length).toBe(initialReads);
  });

  it("renders an explicit empty state when the stores collection is empty and supports optional demo preview", async () => {
    mockState.stores = [];

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByTestId("admin-empty-state")).toBeInTheDocument();
    });
    expect(screen.getByText(/no stores registered yet/i)).toBeInTheDocument();
    expect(
      screen.queryByText("Ramesh Inventory Business"),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /next/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /previous/i })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: /load demo preview/i }));
    expect(
      screen.getByText("Sharma Kirana & General Store"),
    ).toBeInTheDocument();
    expect(screen.getByText("Gupta General Store")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
  });
});
