import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

interface MockStoreRecord {
  id: string;
  name: string;
  ownerId: string;
  phone: string;
  totalSales: number;
  totalUdhaar: number;
  createdAt: string;
}

const mockState = {
  stores: [] as MockStoreRecord[],
  listStoresCalls: 0,
};

vi.mock("../../services/coreApi", () => ({
  coreApi: {
    listStores: vi.fn(async () => {
      mockState.listStoresCalls += 1;
      return mockState.stores;
    }),
  },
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

import { AdminDashboard } from "../AdminDashboard";

function createSeededStores(total: number): MockStoreRecord[] {
  const baseTime = Date.UTC(2026, 0, 1);
  return Array.from({ length: total }, (_, idx) => {
    const num = idx + 1;
    return {
      id: `store-${num}`,
      name: `Store ${String(num).padStart(3, "0")}`,
      ownerId: `owner-${num}`,
      phone: `+91 98765 ${String(num).padStart(5, "0")}`,
      totalSales: num * 100,
      totalUdhaar: num * 10,
      createdAt: new Date(baseTime + num * 1000).toISOString(),
    };
  });
}

describe("AdminDashboard pagination and platform KPIs via canonical core-engine API", () => {
  beforeEach(() => {
    mockState.stores = [];
    mockState.listStoresCalls = 0;
  });

  it("renders at most 50 stores per page from 550 seeded stores and displays platform KPIs", async () => {
    mockState.stores = createSeededStores(550);

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByText("Store 550")).toBeInTheDocument();
    });

    expect(mockState.listStoresCalls).toBe(1);

    // Platform KPIs reflect all 550 stores
    expect(screen.getByText("550")).toBeInTheDocument();
    // Sum of 1..550 = 151525 => totalSales = 15,152,500
    expect(
      screen.getByText(`₹${(15152500).toLocaleString()}`),
    ).toBeInTheDocument();
    // Store 501 is the 50th item on page 1; Store 500 should not be rendered yet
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
    expect(prevBtn).toBeEnabled();

    // Navigate back to Page 1
    fireEvent.click(prevBtn);
    await waitFor(() => {
      expect(screen.getByText("Store 550")).toBeInTheDocument();
    });
    expect(prevBtn).toBeDisabled();
  });

  it("filters active page without triggering additional API calls on search input", async () => {
    mockState.stores = createSeededStores(120);

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByText("Store 120")).toBeInTheDocument();
    });

    const initialCalls = mockState.listStoresCalls;
    const searchInput = screen.getByPlaceholderText("Search stores...");
    fireEvent.change(searchInput, { target: { value: "Store 119" } });

    expect(screen.getByText("Store 119")).toBeInTheDocument();
    expect(screen.queryByText("Store 120")).not.toBeInTheDocument();
    expect(mockState.listStoresCalls).toBe(initialCalls);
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
