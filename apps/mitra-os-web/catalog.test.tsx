import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { LoginPage } from "./components/LoginPage";
import Pricing from "./components/Pricing";
import { RazorpayCheckoutButton } from "./components/RazorpayCheckoutButton";
import { AuthSessionProvider } from "./contexts/AuthSessionContext";
import { clearCatalogClientCache } from "./lib/catalogClient";

describe("Runtime Pricing & Copy Catalog UI", () => {
  beforeEach(() => {
    clearCatalogClientCache();
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("renders LoginPage with D badge, English/Hinglish toggle, Live INR Pricing, Current Plans strip, and no admin engineering button", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Catalog offline"));

    render(
      <HelmetProvider>
        <MemoryRouter>
          <AuthSessionProvider>
            <LoginPage />
          </AuthSessionProvider>
        </MemoryRouter>
      </HelmetProvider>
    );

    expect(screen.getByText("D")).toBeTruthy();
    expect(screen.getByText("Live INR Pricing")).toBeTruthy();
    expect(screen.getByText("Khata Basic")).toBeTruthy();
    expect(screen.getByText("Free")).toBeTruthy();
    expect(screen.getByText("Merchant Pro")).toBeTruthy();
    expect(screen.getByText("₹299/mo")).toBeTruthy();
    expect(screen.getByText("Growth + Supply")).toBeTruthy();
    expect(screen.getByText("₹899/mo")).toBeTruthy();
    expect(screen.queryByText(/SuperAdmin & Engineering Bible/i)).toBeNull();
    expect(screen.queryByText(/₹599/)).toBeNull();

    // Switch to Hinglish
    fireEvent.click(screen.getByRole("button", { name: "Hinglish" }));
    await waitFor(() => {
      expect(screen.getByText("Demo Merchant Dashboard Kholein")).toBeTruthy();
    });
  });

  it("falls back cleanly on Pricing page when catalog API is unreachable", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network error"));

    render(
      <HelmetProvider>
        <MemoryRouter>
          <Pricing />
        </MemoryRouter>
      </HelmetProvider>
    );

    expect(screen.getByText("Khata Basic")).toBeTruthy();
    expect(screen.getByText("Free Forever")).toBeTruthy();
    expect(screen.getByText("Merchant Pro")).toBeTruthy();
    expect(screen.getByText("₹299/mo")).toBeTruthy();
    expect(screen.getByText("Growth + Supply")).toBeTruthy();
    expect(screen.getByText("₹899/mo")).toBeTruthy();
  });

  it("sends planId (not client amount) to /api/create-subscription in RazorpayCheckoutButton", async () => {
    vi.stubEnv("VITE_RAZORPAY_KEY_ID", "rzp_test_catalog");
    (window as any).Razorpay = vi.fn();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/leads")) {
        return new Response(
          JSON.stringify({
            success: true,
            leadId: "DM-20261211-CAT01",
            referenceId: "DM-20261211-CAT01",
            webhookStatus: "delivered",
            message: "Saved",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ error: "Unable to verify live plan pricing" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    });

    try {
      render(
        <RazorpayCheckoutButton
          planId="merchant-pro"
          amount={299}
          planName="Merchant Pro"
        />
      );

      fireEvent.click(screen.getByRole("button", { name: /Subscribe ₹299/i }));

      // Complete buyer details modal before checkout
      fireEvent.change(screen.getByLabelText(/your name/i), {
        target: { value: "Ramesh Gupta" },
      });
      fireEvent.change(screen.getByLabelText(/whatsapp number/i), {
        target: { value: "9876543210" },
      });
      fireEvent.click(screen.getByRole("button", { name: /continue to pay/i }));

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          "/api/create-subscription",
          expect.objectContaining({
            method: "POST",
          })
        );
      });

      const createSubCall = fetchMock.mock.calls.find(
        ([url]) => url === "/api/create-subscription"
      );
      expect(createSubCall).toBeTruthy();
      const parsedBody = JSON.parse(String(createSubCall?.[1]?.body));
      expect(parsedBody.planId).toBe("merchant-pro");
      expect(parsedBody.amount).toBeUndefined();
      const alertNode = await screen.findByRole("alert");
      expect(alertNode.textContent).toMatch(/Unable to verify live plan pricing/i);
    } finally {
      vi.unstubAllEnvs();
      delete (window as any).Razorpay;
    }
  });
});
