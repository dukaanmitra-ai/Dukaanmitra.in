import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const mockGetIdToken = vi.fn().mockResolvedValue("mock-firebase-id-token");

vi.mock("../firebase", () => ({
  auth: {
    currentUser: {
      uid: "usr_merchant_1",
      displayName: "Sharma Kirana",
      email: "sharma@dukaanmitra.in",
      phoneNumber: "+919876543210",
      getIdToken: (...args: unknown[]) => mockGetIdToken(...args),
    },
  },
}));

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
    mockGetIdToken.mockResolvedValue("mock-firebase-id-token");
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

  it("does not inject the Razorpay script until click, then loads it once and opens checkout", async () => {
    const openMock = vi.fn();
    const onMock = vi.fn();
    const RazorpayCtor = vi.fn().mockImplementation(function () {
      return { open: openMock, on: onMock };
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        order_id: "order_test_123",
        amount: 29900,
        currency: "INR",
      }),
    });
    globalThis.fetch = fetchMock as any;

    render(<RazorpayCheckoutButton planId="merchant_pro" />);

    expect(
      document.querySelector(`script[src="${RAZORPAY_URL}"]`),
    ).toBeNull();

    const button = screen.getByRole("button", { name: /Upgrade to ₹299\/mo/i });
    fireEvent.click(button);

    // Script should now be dynamically injected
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
      "/api/create-order",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer mock-firebase-id-token",
        }),
      }),
    );
    expect(RazorpayCtor).toHaveBeenCalledWith(
      expect.objectContaining({
        order_id: "order_test_123",
        amount: 29900,
        currency: "INR",
        description: "Merchant Pro Subscription (₹299/mo)",
      }),
    );
    expect(onMock).toHaveBeenCalledWith("payment.failed", expect.any(Function));
    expect(window.gtag).toHaveBeenCalledWith("event", "payment_initiated", {
      plan_id: "merchant_pro",
      plan_name: "Merchant Pro",
      amount: 299,
    });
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
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        order_id: "order_retry_456",
        amount: 89900,
        currency: "INR",
      }),
    });
    globalThis.fetch = fetchMock as any;

    render(<RazorpayCheckoutButton planId="growth_supply" />);

    const button = screen.getByRole("button", { name: /Upgrade to ₹899\/mo/i });
    fireEvent.click(button);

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
      "payment_initialization_error",
      expect.objectContaining({
        plan_id: "growth_supply",
        plan_name: "Growth + Supply",
        amount: 899,
        error: expect.stringContaining("Failed to load Razorpay checkout script"),
      }),
    );
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/create-order",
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
