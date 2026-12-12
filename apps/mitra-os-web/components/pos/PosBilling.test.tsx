import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { StoreDashboard } from "../StoreDashboard";
import { PosBillingModule } from "../dashboard/PosBillingModule";
import { InventoryModule } from "../dashboard/InventoryModule";

// Mock Firebase & Gemini services so StoreDashboard renders cleanly in jsdom
vi.mock("../../firebase", () => ({
  db: {},
}));
vi.mock("../../services/geminiService", () => ({
  generateAlertAction: vi.fn(),
  generateMarketingContent: vi.fn(),
  generateMarketingPoster: vi.fn(),
}));

function renderDashboardRoute(initialPath: string) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/dashboard" element={<StoreDashboard storeId="demo-mode" />}>
          <Route path="pos" element={<PosBillingModule />} />
          <Route path="inventory" element={<InventoryModule />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe("StoreDashboard POS Billing & Live Inventory", () => {
  it("completes a 3-item walk-in cash checkout in 4 clicks without a phone number and deducts stock", async () => {
    renderDashboardRoute("/dashboard/pos");

    // Wait for catalog to load
    await screen.findByText("Amul Gold 500ml");

    // 3 clicks to add 3 items with mixed GST slabs (0%, 5%, 18%)
    fireEvent.click(screen.getByTestId("add-product-AMUL-GOLD-500"));
    fireEvent.click(screen.getByTestId("add-product-FORT-OIL-1L"));
    fireEvent.click(screen.getByTestId("add-product-BRIT-MARIE-200"));

    // Verify GST breakdown: 34 (0%) + 165 (5%) + 35 (18%) = 234.00
    expect(screen.getByTestId("pos-grand-total").textContent).toBe("₹234.00");
    expect(screen.getByTestId("pos-cgst-val").textContent).not.toBe("₹0.00");
    expect(screen.getByTestId("pos-sgst-val").textContent).not.toBe("₹0.00");

    // 4th click: Complete & Print (80mm) — no phone number entered!
    fireEvent.click(screen.getByTestId("pos-complete-print-btn"));

    // Thermal receipt modal opens with sequential FY invoice number
    const dialog = await screen.findByRole("dialog", { name: /80mm Thermal GST Receipt/i });
    expect(within(dialog).getByText(/TAX INVOICE \(80mm\)/i)).toBeTruthy();
    expect(within(dialog).getByText(/Walk-in Cash/i)).toBeTruthy();

    // Close modal and verify stock was decremented immediately (Amul Gold 18 -> 17)
    fireEvent.click(screen.getByRole("button", { name: /Close receipt modal/i }));
    expect(screen.getByText(/Stock: 17 pcs/i)).toBeTruthy();
  });

  it("loads live inventory table with HSN/GST slabs and updates stock on Restock", async () => {
    renderDashboardRoute("/dashboard/inventory");

    await screen.findByText("Live Store Inventory");
    expect(screen.getAllByText("Tata Salt 1kg").length).toBeGreaterThan(0);
    expect(screen.getByText("2501")).toBeTruthy();
    expect(screen.getByText(/3 pcs \(Low Stock\)/i)).toBeTruthy();

    // Restock Tata Salt (+10 default)
    fireEvent.click(screen.getByTestId("restock-btn-TATA-SALT-1KG"));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(screen.getByText(/13 pcs/i)).toBeTruthy();
    });
  });
});
