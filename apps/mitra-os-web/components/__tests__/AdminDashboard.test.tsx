import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

interface MockStoreDoc {
  id: string;
  name: string;
  ownerUid: string;
  phone: string;
  whatsappNumber: string;
  totalSales: number;
  totalUdhaar: number;
  createdAt: string;
}

const mockState = {
  stores: [] as MockStoreDoc[],
  fetchPageCalls: [] as Array<{
    cursor?: string | null;
    limit?: number;
    returnedCount: number;
  }>,
  mrrCalls: 0,
};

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

vi.mock("../../services/storeService", () => ({
  fetchStoresPage: vi.fn(async (opts: { cursor?: string | null; limit?: number } = {}) => {
    const ordered = [...mockState.stores].sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
    );
    let startIdx = 0;
    if (opts.cursor) {
      const idx = ordered.findIndex((s) => s.id === opts.cursor);
      startIdx = idx >= 0 ? idx + 1 : ordered.length;
    }
    const pageSize = opts.limit ?? 50;
    const slice = ordered.slice(startIdx, startIdx + pageSize);
    const hasNextPage = startIdx + pageSize < ordered.length;
    const nextCursor = hasNextPage && slice.length > 0 ? slice[slice.length - 1].id : null;

    mockState.fetchPageCalls.push({
      cursor: opts.cursor,
      limit: pageSize,
      returnedCount: slice.length,
    });

    return {
      stores: slice,
      hasNextPage,
      nextCursor,
    };
  }),
  fetchPlatformMrrSummary: vi.fn(async () => {
    mockState.mrrCalls += 1;
    const totalStores = mockState.stores.length;
    const totalSales = mockState.stores.reduce((acc, s) => acc + (s.totalSales || 0), 0);
    const totalUdhaar = mockState.stores.reduce((acc, s) => acc + (s.totalUdhaar || 0), 0);
    return {
      totalStores,
      totalSales,
      totalUdhaar,
      totalMrr: 0,
    };
  }),
}));

import { AdminDashboard } from "../AdminDashboard";

function createSeededStores(total: number): MockStoreDoc[] {
  const baseTime = Date.UTC(2026, 0, 1);
  return Array.from({ length: total }, (_, idx) => {
    const num = idx + 1;
    const phone = `+91 98765 ${String(num).padStart(5, "0")}`;
    return {
      id: `store-${num}`,
      name: `Store ${String(num).padStart(3, "0")}`,
      ownerUid: `owner-${num}`,
      phone,
      whatsappNumber: phone,
      totalSales: num * 100,
      totalUdhaar: num * 10,
      createdAt: new Date(baseTime + num * 1000).toISOString(),
    };
  });
}

describe("AdminDashboard cursor pagination and core-engine PostgreSQL KPI aggregations", () => {
  beforeEach(() => {
    mockState.stores = [];
    mockState.fetchPageCalls = [];
    mockState.mrrCalls = 0;
  });

  it("reads at most 50 stores per page from 550 seeded stores and displays core-engine KPIs", async () => {
    mockState.stores = createSeededStores(550);

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByText("Store 550")).toBeInTheDocument();
    });

    expect(mockState.fetchPageCalls).toHaveLength(1);
    expect(mockState.fetchPageCalls[0].returnedCount).toBe(50);
    expect(mockState.fetchPageCalls[0].limit).toBe(50);
    expect(mockState.fetchPageCalls[0].cursor).toBeNull();

    // Server-side KPI aggregations reflect all 550 stores
    expect(mockState.mrrCalls).toBe(1);
    expect(screen.getByText("550")).toBeInTheDocument();
    expect(screen.getByText(`₹${(15152500).toLocaleString()}`)).toBeInTheDocument();
    expect(screen.getByText("Store 501")).toBeInTheDocument();
    expect(screen.queryByText("Store 500")).not.toBeInTheDocument();

    const prevBtn = screen.getByRole("button", { name: /previous/i });
    const nextBtn = screen.getByRole("button", { name: /next/i });
    expect(prevBtn).toBeDisabled();
    expect(nextBtn).toBeEnabled();

    // Navigate to Page 2
    fireEvent.click(nextBtn);
    await waitFor(() => {
      expect(screen.getByText("Store 500")).toBeInTheDocument();
    });
    expect(mockState.fetchPageCalls).toHaveLength(2);
    expect(mockState.fetchPageCalls[1].returnedCount).toBe(50);
    expect(mockState.fetchPageCalls[1].cursor).toBe("store-501");
    expect(prevBtn).toBeEnabled();

    // Navigate back to Page 1
    fireEvent.click(prevBtn);
    await waitFor(() => {
      expect(screen.getByText("Store 550")).toBeInTheDocument();
    });
    expect(prevBtn).toBeDisabled();
  });

  it("filters active page without triggering additional API reads on search input", async () => {
    mockState.stores = createSeededStores(120);

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByText("Store 120")).toBeInTheDocument();
    });

    const initialReads = mockState.fetchPageCalls.length;
    const searchInput = screen.getByPlaceholderText("Search stores...");
    fireEvent.change(searchInput, { target: { value: "Store 119" } });

    expect(screen.getByText("Store 119")).toBeInTheDocument();
    expect(screen.queryByText("Store 120")).not.toBeInTheDocument();
    expect(mockState.fetchPageCalls.length).toBe(initialReads);
  });

  it("preserves fallback dummy data when the stores list is empty", async () => {
    mockState.stores = [];

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByText("Ramesh Inventory Business")).toBeInTheDocument();
    });
    expect(screen.getByText("Gupta General Store")).toBeInTheDocument();
    expect(screen.getByText("4")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /next/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /previous/i })).toBeDisabled();
  });
});
