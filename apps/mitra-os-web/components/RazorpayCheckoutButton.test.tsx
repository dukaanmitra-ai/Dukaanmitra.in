import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  RazorpayCheckoutButton,
  loadRazorpayScript,
  resetRazorpayScriptLoader,
} from "./RazorpayCheckoutButton";

const RAZORPAY_URL = "https://checkout.razorpay.com/v1/checkout.js";

describe("RazorpayCheckoutButton on-demand script loading", () => {
  const originalFetch = globalThis.fetch;
  const originalAlert = window.alert;

  beforeEach(() => {
    resetRazorpayScriptLoader();
    document
      .querySelectorAll(`script[src="${RAZORPAY_URL}"]`)
      .forEach((el) => el.remove());
    delete (window as any).Razorpay;
    window.gtag = vi.fn();
    window.alert = vi.fn();
    vi.stubEnv("VITE_RAZORPAY_KEY_ID", "rzp_test_configured");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    window.alert = originalAlert;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("does not inject the Razorpay script until lead capture completes, then loads it once and opens checkout", async () => {
    const openMock = vi.fn();
    const onMock = vi.fn();
    const RazorpayCtor = vi.fn().mockImplementation(function () {
      return { open: openMock, on: onMock };
    });

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/leads") {
        return new Response(
          JSON.stringify({
            success: true,
            leadId: "DM-20261211-RZP01",
            referenceId: "DM-20261211-RZP01",
            webhookStatus: "delivered",
            message: "Saved",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          subscription_id: "sub_test_123",
          amount: 99900,
          currency: "INR",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    globalThis.fetch = fetchMock as any;

    render(<RazorpayCheckoutButton amount={999} planName="Pro Plan" />);

    expect(
      document.querySelector(`script[src="${RAZORPAY_URL}"]`),
    ).toBeNull();

    const button = screen.getByRole("button", { name: "Subscribe ₹999/mo" });
    fireEvent.click(button);

    // Opening the lead capture modal should still not inject the script yet
    expect(
      document.querySelector(`script[src="${RAZORPAY_URL}"]`),
    ).toBeNull();

    fireEvent.change(screen.getByLabelText(/your name/i), {
      target: { value: "Ramesh Merchant" },
    });
    fireEvent.change(screen.getByLabelText(/whatsapp number/i), {
      target: { value: "9876543210" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /continue to pay ₹999/i }),
    );

    // Script should now be dynamically injected after lead capture succeeds
    await waitFor(() => {
      expect(
        document.querySelectorAll(`script[src="${RAZORPAY_URL}"]`),
      ).toHaveLength(1);
    });
    const scripts = document.querySelectorAll(`script[src="${RAZORPAY_URL}"]`);
    expect((scripts[0] as HTMLScriptElement).async).toBe(true);

    // Simulate script finishing load and registering window.Razorpay
    (window as any).Razorpay = RazorpayCtor;
    scripts[0].dispatchEvent(new Event("load"));

    await waitFor(() => {
      expect(openMock).toHaveBeenCalledTimes(1);
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/create-subscription",
      expect.objectContaining({ method: "POST" }),
    );
    expect(RazorpayCtor).toHaveBeenCalledWith(
      expect.objectContaining({
        subscription_id: "sub_test_123",
        description: "Pro Plan Monthly Subscription (₹999/mo)",
      }),
    );
    expect(onMock).toHaveBeenCalledWith("payment.failed", expect.any(Function));
    expect(window.gtag).toHaveBeenCalledWith(
      "event",
      "subscription_initiated",
      expect.objectContaining({
        plan_name: "Pro Plan",
        plan_key: "growth_supply",
        amount: 999,
        lead_id: "DM-20261211-RZP01",
      }),
    );
    expect(button).not.toBeDisabled();
  });

  it("deduplicates concurrent script load requests into a single script tag", async () => {
    const p1 = loadRazorpayScript();
    const p2 = loadRazorpayScript();

    expect(p1).toBe(p2);
    const scripts = document.querySelectorAll(`script[src="${RAZORPAY_URL}"]`);
    expect(scripts).toHaveLength(1);

    (window as any).Razorpay = vi.fn();
    scripts[0].dispatchEvent(new Event("load"));

    await expect(Promise.all([p1, p2])).resolves.toEqual([
      undefined,
      undefined,
    ]);
  });

  it("shows inline error status, tracks error, resets button state on script load failure, and allows retry", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/leads") {
        return new Response(
          JSON.stringify({
            success: true,
            leadId: "DM-20261211-RZP02",
            referenceId: "DM-20261211-RZP02",
            webhookStatus: "delivered",
            message: "Saved",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          subscription_id: "sub_retry_456",
          amount: 49900,
          currency: "INR",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    globalThis.fetch = fetchMock as any;

    render(<RazorpayCheckoutButton amount={499} planName="Starter Plan" />);

    const button = screen.getByRole("button", { name: "Subscribe ₹499/mo" });
    fireEvent.click(button);

    fireEvent.change(screen.getByLabelText(/your name/i), {
      target: { value: "Suresh Kirana" },
    });
    fireEvent.change(screen.getByLabelText(/whatsapp number/i), {
      target: { value: "9811223344" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /continue to pay ₹499/i }),
    );

    await waitFor(() => {
      expect(
        document.querySelector(`script[src="${RAZORPAY_URL}"]`),
      ).not.toBeNull();
    });

    const script = document.querySelector(`script[src="${RAZORPAY_URL}"]`);
    script!.dispatchEvent(new Event("error"));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Failed to load Razorpay checkout script/i,
      );
    });
    expect(window.alert).not.toHaveBeenCalled();

    expect(window.gtag).toHaveBeenCalledWith(
      "event",
      "subscription_initialization_error",
      expect.objectContaining({
        plan_name: "Starter Plan",
        amount: 499,
        lead_id: "DM-20261211-RZP02",
        error: expect.stringContaining("Failed to load Razorpay checkout script"),
      }),
    );
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/create-subscription",
      expect.anything(),
    );
    expect(button).not.toBeDisabled();
    // Failed script tag is cleaned up so retry can inject a fresh one
    expect(
      document.querySelector(`script[src="${RAZORPAY_URL}"]`),
    ).toBeNull();

    // Retry should succeed
    const openMock = vi.fn();
    const RazorpayCtor = vi.fn().mockImplementation(function () {
      return { open: openMock, on: vi.fn() };
    });

    fireEvent.click(button);
    fireEvent.change(screen.getByLabelText(/your name/i), {
      target: { value: "Suresh Kirana" },
    });
    fireEvent.change(screen.getByLabelText(/whatsapp number/i), {
      target: { value: "9811223344" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /continue to pay ₹499/i }),
    );

    await waitFor(() => {
      expect(
        document.querySelector(`script[src="${RAZORPAY_URL}"]`),
      ).not.toBeNull();
    });
    const retryScript = document.querySelector(`script[src="${RAZORPAY_URL}"]`);
    (window as any).Razorpay = RazorpayCtor;
    retryScript!.dispatchEvent(new Event("load"));

    await waitFor(() => {
      expect(openMock).toHaveBeenCalledTimes(1);
    });
  });

  it("rejects cleanly if the Razorpay script times out", async () => {
    vi.useFakeTimers();
    const loadPromise = loadRazorpayScript(500);
    vi.advanceTimersByTime(500);

    await expect(loadPromise).rejects.toThrow(/Timed out while loading Razorpay/);
    expect(
      document.querySelector(`script[src="${RAZORPAY_URL}"]`),
    ).toBeNull();
  });
});
