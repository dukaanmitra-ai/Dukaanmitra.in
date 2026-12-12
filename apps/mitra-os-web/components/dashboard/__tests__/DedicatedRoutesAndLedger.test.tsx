import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import App from "../../../App";

// Mock ResizeObserver for Recharts ResponsiveContainer in jsdom
class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;

// Mock firebase auth with a verified active client session (dm_demo_auth is no longer trusted)
vi.mock("firebase/auth", async () => {
  const actual = await vi.importActual<typeof import("firebase/auth")>("firebase/auth");
  const verifiedClientUser = {
    uid: "usr_demo_merchant_1",
    displayName: "Sharma Ji (Kirana Store)",
    email: "sharma.kirana@dukaanmitra.in",
    getIdTokenResult: async () => ({
      claims: {
        role: "client",
        status: "active",
        shopId: "sharma-kirana-demo",
      },
    }),
  };
  return {
    ...actual,
    onAuthStateChanged: (_auth: unknown, cb: (user: typeof verifiedClientUser) => void) => {
      cb(verifiedClientUser);
      return () => {};
    },
    signOut: vi.fn().mockResolvedValue(undefined),
  };
});

function seedDemoAuth() {
  // No-op: authenticated merchant session is provided via verified Firebase claims mock above.
}

function renderAt(initialRoute: string) {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[initialRoute]}>
        <App />
      </MemoryRouter>
    </HelmetProvider>,
  );
}

describe("Dedicated merchant routes, inline ledger forms, and Udhaar balances", () => {
  beforeEach(() => {
    localStorage.clear();
    seedDemoAuth();
  });

  it("renders dedicated merchant sidebar links with no public marketing routes and Public Website in a new tab", async () => {
    renderAt("/dashboard");

    const mainNav = await screen.findByRole("navigation", { name: "Primary" });
    const links = within(mainNav).getAllByRole("link");
    const hrefs = links.map((l) => l.getAttribute("href"));

    expect(hrefs).toEqual([
      "/dashboard",
      "/dashboard/ledger",
      "/dashboard/inventory",
      "/whatsapp",
      "/dashboard/alerts",
      "/dashboard/marketing",
    ]);

    // Ensure no public marketing routes appear inside Core Navigation
    for (const forbidden of ["/features", "/services", "/free-tools", "/blog", "/knowledge"]) {
      expect(hrefs).not.toContain(forbidden);
    }

    // Ensure the old 6-item horizontal tab strip is gone
    expect(screen.queryByRole("button", { name: /Inventory Scanner/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Marketing Hub/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /QR Assets/i })).not.toBeInTheDocument();

    // Public Website footer link opens in a new tab
    const publicLinks = screen.getAllByRole("link", { name: /Public Website/i });
    expect(publicLinks.length).toBeGreaterThan(0);
    for (const link of publicLinks) {
      expect(link).toHaveAttribute("href", "/");
      expect(link).toHaveAttribute("target", "_blank");
    }
  });

  it("navigates directly to each dedicated /dashboard/* module inside the merchant sidebar", async () => {
    const routes: { path: string; expectedText: RegExp }[] = [
      { path: "/dashboard/ledger", expectedText: /Sales & Udhaar Ledger/i },
      { path: "/dashboard/inventory", expectedText: /Add Stock Item/i },
      { path: "/dashboard/alerts", expectedText: /Smart Recovery/i },
      { path: "/dashboard/marketing", expectedText: /AI Creative Studio/i },
    ];

    for (const { path, expectedText } of routes) {
      const { unmount } = renderAt(path);
      expect(await screen.findByRole("navigation", { name: "Primary" })).toBeInTheDocument();
      expect(await screen.findByText(expectedText)).toBeInTheDocument();
      unmount();
    }
  });

  it("displays Ramesh Singh pending balance ₹2,500 instead of totalLTV ₹4,500 and opens reminder preview", async () => {
    renderAt("/dashboard");

    const rameshRow = (await screen.findByText("Ramesh Singh")).closest("div")?.parentElement?.parentElement;
    expect(rameshRow).toBeTruthy();

    // Pending balance is ₹2,500 in red, NOT ₹4,500
    expect(within(rameshRow as HTMLElement).getByText("₹2,500")).toBeInTheDocument();

    const remindBtn = within(rameshRow as HTMLElement).getByRole("button", {
      name: /Send Reminder/i,
    });
    fireEvent.click(remindBtn);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/₹2,500/)).toBeInTheDocument();
    expect(within(dialog).getAllByText(/Ramesh Singh/).length).toBeGreaterThan(0);
  });

  it("validates and records Sale, Udhaar, and Payment entries via inline Quick Entry", async () => {
    renderAt("/dashboard");

    const recordBtn = await screen.findByRole("button", { name: /^Record$/i });

    // Validation: submitting empty amount shows error
    fireEvent.click(recordBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent(/valid amount/i);

    // Record a Sale of ₹300
    fireEvent.change(screen.getByLabelText("Items"), {
      target: { value: "5kg Rice" },
    });
    fireEvent.change(screen.getByLabelText("Amount"), {
      target: { value: "300" },
    });
    fireEvent.click(recordBtn);

    await waitFor(() => {
      // Total Sales updates from ₹45,200 to ₹45,500
      expect(screen.getByText("₹45,500")).toBeInTheDocument();
      expect(screen.getByText("5kg Rice")).toBeInTheDocument();
    });

    // Switch to Udhaar: requires customer name
    fireEvent.click(screen.getByRole("button", { name: /^Udhaar$/i }));
    fireEvent.change(screen.getByLabelText("Amount"), {
      target: { value: "500" },
    });
    fireEvent.click(recordBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Customer name is required/i);

    // Provide customer name for Udhaar
    fireEvent.change(screen.getByLabelText("Customer Name"), {
      target: { value: "Ramesh Singh" },
    });
    fireEvent.change(screen.getByLabelText("Items"), {
      target: { value: "Cooking Oil" },
    });
    fireEvent.click(recordBtn);

    await waitFor(() => {
      // Total Udhaar updates from ₹12,500 to ₹13,000, and Ramesh Singh balance from ₹2,500 to ₹3,000
      expect(screen.getByText("₹13,000")).toBeInTheDocument();
      expect(screen.getByText("₹3,000")).toBeInTheDocument();
    });

    // Switch to Payment for Ramesh Singh of ₹1,000
    fireEvent.click(screen.getByRole("button", { name: /^Payment$/i }));
    fireEvent.change(screen.getByLabelText("Customer Name"), {
      target: { value: "Ramesh Singh" },
    });
    fireEvent.change(screen.getByLabelText("Amount"), {
      target: { value: "1000" },
    });
    fireEvent.click(recordBtn);

    await waitFor(() => {
      // Total Udhaar updates from ₹13,000 to ₹12,000, Ramesh Singh balance from ₹3,000 to ₹2,000
      expect(screen.getByText("₹12,000")).toBeInTheDocument();
      expect(screen.getByText("₹2,000")).toBeInTheDocument();
    });
  });

  it("allows adding stock items via inline Add Item form in /dashboard/inventory", async () => {
    renderAt("/dashboard/inventory");

    const addBtn = await screen.findByRole("button", { name: /Add Item/i });

    // Validation when empty
    fireEvent.click(addBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Item name is required/i);

    // Fill and submit
    fireEvent.change(screen.getByLabelText(/Item Name/i), {
      target: { value: "Parle-G Family Pack" },
    });
    fireEvent.change(screen.getByLabelText(/^Quantity/i), {
      target: { value: "25" },
    });
    fireEvent.change(screen.getByLabelText(/Price/i), {
      target: { value: "60" },
    });
    fireEvent.click(addBtn);

    expect(await screen.findByText("Parle-G Family Pack")).toBeInTheDocument();
    expect(screen.getByText("25 pcs")).toBeInTheDocument();
  });
});
