import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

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

vi.mock("firebase/firestore", () => ({
  collection: vi.fn((_db: unknown, path: string) => ({ type: "collection", path })),
  query: vi.fn((ref: unknown) => ({ type: "query", ref })),
  orderBy: vi.fn(() => ({ type: "orderBy" })),
  limit: vi.fn(() => ({ type: "limit" })),
  startAfter: vi.fn(() => ({ type: "startAfter" })),
  count: vi.fn(() => ({ type: "count" })),
  sum: vi.fn(() => ({ type: "sum" })),
  getDocs: vi.fn(async () => ({ docs: [] })),
  getAggregateFromServer: vi.fn(async () => ({
    data: () => ({ totalStores: 2, totalSales: 10000, totalUdhaar: 1200 }),
  })),
}));

import { AdminDashboard } from "../AdminDashboard";
import { ApprovalQueuePanel } from "../ApprovalQueuePanel";

const MOCK_PROPOSALS = [
  {
    id: "prop_fin_101",
    business_id: "shop_sharma",
    store_name: "Sharma Kirana",
    actor_id: "usr_sales_1",
    requester_name: "Munim AI Bot",
    action_type: "ledger.debit",
    source_system: "proposal_engine",
    required_tier: "finance",
    status: "pending_approval",
    payload: {
      action: "record_ledger_entry",
      customer_name: "Ramesh Kumar",
      entry_type: "debit",
      amount: 12500,
    },
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 45 * 60 * 1000).toISOString(),
    resolved_at: null,
    resolved_by: null,
    decision_notes: null,
    transitions: [
      {
        id: "tr_1",
        from_status: null,
        to_status: "pending_approval",
        actor_id: "usr_sales_1",
        actor_role: "sales_rep",
        notes: "Ledger debit requested",
        created_at: new Date().toISOString(),
      },
    ],
  },
  {
    id: "prop_del_202",
    business_id: "shop_verma",
    store_name: "Verma General Store",
    actor_id: "usr_sales_2",
    requester_name: "Inventory Agent",
    action_type: "stock_change",
    source_system: "inventory_agent",
    required_tier: "delivery_lead",
    status: "pending_approval",
    payload: {
      product_name: "Maggi Noodles",
      delta: 10,
    },
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    resolved_at: null,
    resolved_by: null,
    decision_notes: null,
    transitions: [],
  },
];

describe("AdminDashboard Approval Queue tab", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("switches to Approval Queue from AdminDashboard and approves a proposal in <= 3 clicks", async () => {
    render(<AdminDashboard />);

    // Click 1: Switch to Approval Queue tab
    const queueTab = await screen.findByRole("button", { name: /Approval Queue/i });
    fireEvent.click(queueTab);

    // First proposal is auto-selected in the inspector
    await waitFor(() => {
      expect(screen.getByTestId("approval-queue-workspace")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Approve & Execute/i })).toBeInTheDocument();
    });

    // Click 2: Approve directly from inspector (2 clicks total from AdminDashboard)
    fireEvent.click(screen.getByRole("button", { name: /Approve & Execute/i }));

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(/approved/i);
    });
  });

  it("calls live FastAPI approve and reject endpoints when apiBaseUrl and authToken are configured", async () => {
    const proposals = MOCK_PROPOSALS.map((p) => ({ ...p }));
    const fetchMock = vi.fn(async (input: unknown, init?: { method?: string }) => {
      const url = String(input);
      if (url.includes("/approve") && init?.method === "POST") {
        return new Response(JSON.stringify({ status: "approved", proposal_id: "prop_fin_101" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/reject") && init?.method === "POST") {
        return new Response(JSON.stringify({ status: "rejected", proposal_id: "prop_del_202" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          proposals,
          pending_count: proposals.length,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ApprovalQueuePanel
        apiBaseUrl="http://127.0.0.1:8000"
        authToken="test-bearer-token"
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByText(/Sharma Kirana/i).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole("button", { name: /Approve & Execute/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "http://127.0.0.1:8000/api/v1/ai/proposals/prop_fin_101/approve",
        expect.objectContaining({ method: "POST" }),
      );
    });

    // Select second proposal and reject
    fireEvent.click(screen.getByText(/Verma General Store/i));
    fireEvent.click(screen.getByRole("button", { name: /Reject/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "http://127.0.0.1:8000/api/v1/ai/proposals/prop_del_202/reject",
        expect.objectContaining({ method: "POST" }),
      );
    });
  });
});
