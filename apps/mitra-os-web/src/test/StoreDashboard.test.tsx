import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mockSnapshots: Record<string, any> = {};

vi.mock("firebase/firestore", () => ({
  doc: vi.fn((_db: any, ...segments: string[]) => ({ path: segments.join("/") })),
  collection: vi.fn((parent: any, name: string) => ({
    path: `${parent.path}/${name}`,
  })),
  query: vi.fn((ref: any) => ref),
  where: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  onSnapshot: vi.fn((ref: any, cb: (snap: any) => void) => {
    const entry = mockSnapshots[ref.path];
    if (entry?.type === "doc") {
      cb({
        id: entry.id,
        exists: () => entry.exists,
        data: () => entry.data,
      });
    } else if (entry?.type === "collection") {
      cb({
        docs: entry.docs.map((d: any) => ({
          id: d.id,
          data: () => d.data,
        })),
      });
    }
    return () => {};
  }),
}));

vi.mock("../../firebase", () => ({
  db: {},
  auth: { currentUser: null },
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: any) => <div>{children}</div>,
  BarChart: ({ children }: any) => <div>{children}</div>,
  Bar: ({ children }: any) => <div>{children}</div>,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
  Cell: () => null,
}));

import { StoreDashboard } from "../../components/StoreDashboard";

describe("StoreDashboard", () => {
  beforeEach(() => {
    for (const key of Object.keys(mockSnapshots)) {
      delete mockSnapshots[key];
    }
    vi.restoreAllMocks();
  });

  it("shows clean zero totals and onboarding prompt for a new Firestore store", () => {
    mockSnapshots["stores/store_new"] = {
      type: "doc",
      id: "store_new",
      exists: true,
      data: { name: "Amit's Retail Store", totalSales: 0, totalUdhaar: 0 },
    };
    mockSnapshots["stores/store_new/transactions"] = {
      type: "collection",
      docs: [],
    };
    mockSnapshots["stores/store_new/customers"] = {
      type: "collection",
      docs: [],
    };

    render(
      <MemoryRouter>
        <StoreDashboard storeId="store_new" />
      </MemoryRouter>,
    );

    expect(screen.getByText("Amit's Retail Store")).toBeInTheDocument();
    expect(screen.getByText(/Welcome to your clean Digital Khata/i)).toBeInTheDocument();
    expect(screen.getByText(/Log First Transaction/i)).toBeInTheDocument();
    expect(screen.queryByText(/OPTIMIZE/i)).not.toBeInTheDocument();
  });

  it("renders exact cust.balance and formatted lastTransactionAt, and wires Send Reminder without alert()", () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});

    mockSnapshots["stores/store_live"] = {
      type: "doc",
      id: "store_live",
      exists: true,
      data: {
        name: "Verma General Store",
        totalSales: 1200,
        totalUdhaar: 750,
        subscription: {
          planId: "merchant_pro",
          planName: "Merchant Pro",
          status: "active",
          orderId: "order_1",
          paymentId: "pay_1",
          activatedAt: "2026-12-10T10:00:00.000Z",
          currentPeriodEnd: "2027-01-09T10:00:00.000Z",
        },
      },
    };
    mockSnapshots["stores/store_live/transactions"] = {
      type: "collection",
      docs: [
        {
          id: "tx_1",
          data: {
            storeId: "store_live",
            customerId: "cust_1",
            type: "udhaar",
            amount: 750,
            description: "Atta 10kg",
            timestamp: { toMillis: () => Date.UTC(2026, 11, 5) },
          },
        },
      ],
    };
    mockSnapshots["stores/store_live/customers"] = {
      type: "collection",
      docs: [
        {
          id: "cust_1",
          data: {
            storeId: "store_live",
            name: "Mohan Lal",
            whatsappNumber: "9811122233",
            balance: 750,
            lastTransactionAt: { toMillis: () => Date.UTC(2026, 11, 5) },
          },
        },
      ],
    };

    render(
      <MemoryRouter>
        <StoreDashboard storeId="store_live" />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("active-plan-badge")).toHaveTextContent("Merchant Pro");
    expect(screen.getByText("Mohan Lal")).toBeInTheDocument();
    expect(screen.getAllByText("₹750").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Last activity: 5 Dec 2026/i)).toBeInTheDocument();
    expect(screen.queryByText(/Last seen: Today/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Send Reminder/i }));
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0][0]).toContain("https://wa.me/919811122233?text=");
    expect(alertSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /View All/i }));
    expect(screen.getByText(/Full Transaction Ledger/i)).toBeInTheDocument();
  });

  it("gates unbuilt tabs behind explicit preview cards and renders a real UPI QR on qr tab", async () => {
    render(
      <MemoryRouter>
        <StoreDashboard storeId="demo-mode" />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Live Desk/i }));
    expect(screen.getByText(/Coming Soon • Preview/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Inventory Scanner/i }));
    expect(screen.getByText(/Visual Inventory Scanner/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Smart Alerts/i }));
    expect(screen.getByText(/Private Beta • Coming Soon/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Marketing Hub/i }));
    expect(screen.getByText(/Marketing Hub & Campaign Dispatch/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /QR Assets/i }));
    await waitFor(() => {
      const qrImg = screen.getByAltText(/UPI QR code for/i) as HTMLImageElement;
      expect(qrImg.src).toMatch(/^data:image\/png;base64,/);
    });
    expect(screen.getByText(/upi:\/\/pay\?pa=dukaan%40upi/i)).toBeInTheDocument();
  });
});
