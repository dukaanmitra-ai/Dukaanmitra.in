import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

interface MockShopDoc {
  id: string;
  owner_id: string;
  name: string;
  phone: string;
  whatsapp?: string;
  plan?: "free" | "basic" | "pro" | "enterprise";
  status?: "active" | "trial" | "suspended" | "cancelled" | "locked" | "integrity_lock";
  mrr?: number;
  paid_till?: { toDate: () => Date } | string | null;
  created_at?: { toMillis: () => number };
  delivery_ops?: {
    status?: string;
    source?: string;
  };
}

interface MockGlobalMetricsDoc {
  id: string;
  version: number;
  mrr: number;
  activeSubscriptions: number;
  activeTrials: number;
  churnedShops: number;
  totalShops: number;
  trialToPaidConversionRate: number;
  updatedAt: string;
}

const mockState = {
  shops: [] as MockShopDoc[],
  metrics: null as MockGlobalMetricsDoc | null,
  shopsError: null as (Error & { code?: string }) | null,
  metricsError: null as (Error & { code?: string }) | null,
  collectionPaths: [] as string[],
  docPaths: [] as string[],
  unsubscribeCount: 0,
};

vi.mock("../../firebase", () => ({
  db: { __mockDb: true },
}));

vi.mock("firebase/firestore", () => {
  const collection = vi.fn((_db: unknown, path: string) => {
    mockState.collectionPaths.push(path);
    return { type: "collection", path };
  });

  const doc = vi.fn((_db: unknown, ...segments: string[]) => {
    const fullPath = segments.join("/");
    mockState.docPaths.push(fullPath);
    return { type: "doc", path: fullPath, id: segments[segments.length - 1] };
  });

  const orderBy = vi.fn((field: string, direction: string) => ({
    type: "orderBy",
    field,
    direction,
  }));

  const limit = vi.fn((n: number) => ({ type: "limit", value: n }));

  const query = vi.fn((ref: unknown, ...constraints: unknown[]) => ({
    type: "query",
    ref,
    constraints,
  }));

  const onSnapshot = vi.fn(
    (
      target: { type: string; path?: string; ref?: { path?: string } },
      onNext: (snap: unknown) => void,
      onError?: (err: Error & { code?: string }) => void,
    ) => {
      const isMetricsDoc = target.type === "doc" && target.path === "metrics/global";

      if (isMetricsDoc) {
        if (mockState.metricsError) {
          onError?.(mockState.metricsError);
        } else {
          onNext({
            id: "global",
            exists: () => mockState.metrics !== null,
            data: () => mockState.metrics,
          });
        }
      } else {
        if (mockState.shopsError) {
          onError?.(mockState.shopsError);
        } else {
          onNext({
            docs: mockState.shops.map((shop) => ({
              id: shop.id,
              data: () => {
                const rest: Record<string, unknown> = { ...shop };
                delete rest.id;
                return rest;
              },
            })),
          });
        }
      }

      return () => {
        mockState.unsubscribeCount += 1;
      };
    },
  );

  return {
    collection,
    doc,
    query,
    orderBy,
    limit,
    onSnapshot,
  };
});

import { AdminDashboard } from "../AdminDashboard";

const SAMPLE_METRICS: MockGlobalMetricsDoc = {
  id: "global",
  version: 1,
  mrr: 184500,
  activeSubscriptions: 64,
  activeTrials: 18,
  churnedShops: 3,
  totalShops: 85,
  trialToPaidConversionRate: 34.2,
  updatedAt: "2026-04-20T10:00:00Z",
};

const SAMPLE_SHOPS: MockShopDoc[] = [
  {
    id: "shop-1",
    owner_id: "u1",
    name: "Gupta General Store",
    phone: "+91 98765 00001",
    whatsapp: "+91 98765 00001",
    plan: "pro",
    status: "active",
    mrr: 4999,
    paid_till: { toDate: () => new Date("2025-05-14T00:00:00Z") },
    delivery_ops: { status: "order_confirmed", source: "ondc" },
  },
  {
    id: "shop-2",
    owner_id: "u2",
    name: "Suresh Supermart",
    phone: "+91 98765 00002",
    plan: "pro",
    status: "active",
    mrr: 4999,
    paid_till: { toDate: () => new Date("2025-06-02T00:00:00Z") },
    delivery_ops: { status: "approved_for_launch", source: "mowglai" },
  },
  {
    id: "shop-3",
    owner_id: "u3",
    name: "Sharma Daily Needs",
    phone: "+91 98765 00003",
    plan: "basic",
    status: "trial",
    mrr: 0,
    paid_till: { toDate: () => new Date("2025-04-28T00:00:00Z") },
    delivery_ops: { status: "brief_accepted", source: "mowglai" },
  },
  {
    id: "shop-4",
    owner_id: "u4",
    name: "Patel Kirana & Mart",
    phone: "+91 98765 00004",
    plan: "enterprise",
    status: "active",
    mrr: 14999,
    paid_till: { toDate: () => new Date("2025-05-19T00:00:00Z") },
    delivery_ops: { status: "build_success", source: "mowglai" },
  },
];

describe("AdminDashboard live shops and metrics/global integration", () => {
  beforeEach(() => {
    mockState.shops = [];
    mockState.metrics = null;
    mockState.shopsError = null;
    mockState.metricsError = null;
    mockState.collectionPaths = [];
    mockState.docPaths = [];
    mockState.unsubscribeCount = 0;
  });

  it("subscribes to shops and metrics/global and renders live KPIs, table columns, and delivery insights", async () => {
    mockState.metrics = SAMPLE_METRICS;
    mockState.shops = SAMPLE_SHOPS;

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByText("Gupta General Store")).toBeInTheDocument();
    });

    // Subscribed to authoritative collections, never legacy `stores`
    expect(mockState.collectionPaths).toContain("shops");
    expect(mockState.collectionPaths).not.toContain("stores");
    expect(mockState.docPaths).toContain("metrics/global");

    // Live KPIs from metrics/global
    expect(screen.getByText("₹1,84,500")).toBeInTheDocument();
    expect(screen.getByText("from 64 paid shops")).toBeInTheDocument();
    expect(screen.getByText("64")).toBeInTheDocument();
    expect(screen.getByText("18 active trials")).toBeInTheDocument();
    expect(screen.getAllByText("34.2%").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("3")).toBeInTheDocument();

    // No static +24% or -12% widgets remain
    expect(screen.queryByText("+24%")).not.toBeInTheDocument();
    expect(screen.queryByText("-12%")).not.toBeInTheDocument();

    // Table shows plan, MRR, paid_till, delivery ops pills, and status
    expect(screen.getByText("ONDC Synced")).toBeInTheDocument();
    expect(screen.getByText("Live")).toBeInTheDocument();
    expect(screen.getByText("Brief Pending")).toBeInTheDocument();
    expect(screen.getByText("QA Review")).toBeInTheDocument();
    expect(screen.getByText("14 May 2025")).toBeInTheDocument();

    // Delivery Ops Handoff counts computed from live shops
    expect(screen.getByTestId("handoff-ondc-count")).toHaveTextContent("1");
    expect(screen.getByTestId("handoff-qa-count")).toHaveTextContent("1");
    expect(screen.getByTestId("handoff-pending-count")).toHaveTextContent("1");
  });

  it("shows explicit empty state with zero dummy records when shops collection is empty", async () => {
    mockState.metrics = {
      ...SAMPLE_METRICS,
      mrr: 0,
      activeSubscriptions: 0,
      activeTrials: 0,
      churnedShops: 0,
      totalShops: 0,
      trialToPaidConversionRate: 0,
    };
    mockState.shops = [];

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(
        screen.getByText("No platform shops found in Firestore."),
      ).toBeInTheDocument();
    });

    // Zero synthetic dummy records
    expect(screen.queryByText("Ramesh Inventory Business")).not.toBeInTheDocument();
    expect(screen.queryByText("Gupta General Store")).not.toBeInTheDocument();
    expect(screen.queryByText("Suresh Supermart")).not.toBeInTheDocument();
  });

  it("shows explicit notice when metrics/global document is missing without injecting dummy records", async () => {
    mockState.metrics = null;
    mockState.shops = [];

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(/metrics\/global/i);
    });

    expect(
      screen.getByText("No platform shops found in Firestore."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Ramesh Inventory Business")).not.toBeInTheDocument();
  });

  it("renders permission-denied error banner without dummy stores for unauthorized sessions", async () => {
    const permError = Object.assign(
      new Error("Missing or insufficient permissions."),
      { code: "permission-denied" },
    );
    mockState.metricsError = permError;
    mockState.shopsError = permError;

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(
        screen.getByText("Super Admin access required"),
      ).toBeInTheDocument();
    });

    expect(screen.getByText("Access Restricted")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Platform shops are hidden until Super Admin access is granted.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Ramesh Inventory Business")).not.toBeInTheDocument();
    expect(screen.queryByText("Gupta General Store")).not.toBeInTheDocument();
  });

  it("filters shops by Delivery Ops, Active, Trial tabs and search query", async () => {
    mockState.metrics = SAMPLE_METRICS;
    mockState.shops = SAMPLE_SHOPS;

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByText("Gupta General Store")).toBeInTheDocument();
    });

    // Filter to Delivery Ops (Brief Pending + QA Review)
    fireEvent.click(screen.getByRole("tab", { name: "Delivery Ops" }));
    expect(screen.getByText("Sharma Daily Needs")).toBeInTheDocument();
    expect(screen.getByText("Patel Kirana & Mart")).toBeInTheDocument();
    expect(screen.queryByText("Gupta General Store")).not.toBeInTheDocument();
    expect(screen.queryByText("Suresh Supermart")).not.toBeInTheDocument();

    // Filter to Trial
    fireEvent.click(screen.getByRole("tab", { name: "Trial" }));
    expect(screen.getByText("Sharma Daily Needs")).toBeInTheDocument();
    expect(screen.queryByText("Patel Kirana & Mart")).not.toBeInTheDocument();

    // Filter back to All Shops and search by WhatsApp/delivery status
    fireEvent.click(screen.getByRole("tab", { name: "All Shops" }));
    const searchInput = screen.getByPlaceholderText(
      "Search shops or WhatsApp...",
    );
    fireEvent.change(searchInput, { target: { value: "ONDC Synced" } });

    expect(screen.getByText("Gupta General Store")).toBeInTheDocument();
    expect(screen.queryByText("Sharma Daily Needs")).not.toBeInTheDocument();
  });
});
