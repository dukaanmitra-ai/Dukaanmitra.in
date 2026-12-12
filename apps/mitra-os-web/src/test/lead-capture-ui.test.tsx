import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { HelmetProvider } from "react-helmet-async";
import Contact from "../../components/Contact";
import Pricing from "../../components/Pricing";
import { RazorpayCheckoutButton } from "../../components/RazorpayCheckoutButton";

describe("Contact page lead capture", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.gtag = vi.fn();
    window.history.pushState({}, "", "/contact?utm_source=google&utm_campaign=studio_os");
  });

  it("submits to POST /api/leads, displays reference ID on HTTP 201, and fires GA4 form_submission", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          leadId: "DM-20261211-TEST01",
          referenceId: "DM-20261211-TEST01",
          webhookStatus: "delivered",
          message: "Saved",
        }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      )
    );

    render(
      <HelmetProvider>
        <Contact />
      </HelmetProvider>
    );

    fireEvent.change(screen.getByLabelText("Your Name"), {
      target: { value: "Ramesh Kirana" },
    });
    fireEvent.change(screen.getByLabelText("WhatsApp Number"), {
      target: { value: "9876543210" },
    });
    fireEvent.change(screen.getByLabelText("Shop or Company Name"), {
      target: { value: "Ramesh Supermart" },
    });
    fireEvent.change(screen.getByLabelText("Work Email"), {
      target: { value: "ramesh@supermart.in" },
    });
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Want a Studio OS demo" },
    });

    fireEvent.click(screen.getByRole("button", { name: /send request/i }));

    await waitFor(() => {
      expect(screen.getByText(/DM-20261211-TEST01/)).toBeInTheDocument();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("/api/leads");
    const sentBody = JSON.parse(String(init?.body));
    expect(sentBody.sourceRoute).toBe("/contact");
    expect(sentBody.utm).toEqual({
      utm_source: "google",
      utm_campaign: "studio_os",
    });

    expect(window.gtag).toHaveBeenCalledWith(
      "event",
      "form_submission",
      expect.objectContaining({
        form_id: "contact_form",
        lead_id: "DM-20261211-TEST01",
      })
    );
  });

  it("keeps form inputs intact, shows error alert, and does NOT fire GA4 on /api/leads failure", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Database temporarily unavailable" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      })
    );

    render(
      <HelmetProvider>
        <Contact />
      </HelmetProvider>
    );

    const nameInput = screen.getByLabelText("Your Name") as HTMLInputElement;
    const phoneInput = screen.getByLabelText("WhatsApp Number") as HTMLInputElement;

    fireEvent.change(nameInput, { target: { value: "Neha Traders" } });
    fireEvent.change(phoneInput, { target: { value: "9811223344" } });
    fireEvent.click(screen.getByRole("button", { name: /send request/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Database temporarily unavailable"
      );
    });

    // Inputs are preserved for retry
    expect(nameInput.value).toBe("Neha Traders");
    expect(phoneInput.value).toBe("9811223344");
    expect(screen.queryByText(/Request Confirmed/i)).not.toBeInTheDocument();
    expect(window.gtag).not.toHaveBeenCalledWith(
      "event",
      "form_submission",
      expect.anything()
    );
  });
});

import { MemoryRouter } from "react-router-dom";
import { auth } from "../../firebase";

describe("Pricing and RazorpayCheckoutButton canonical checkout", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.gtag = vi.fn();
    vi.stubEnv("VITE_RAZORPAY_KEY_ID", "rzp_test_configured");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("routes Khata Basic CTA directly to /login?plan=khata_basic", async () => {
    render(
      <HelmetProvider>
        <MemoryRouter>
          <Pricing />
        </MemoryRouter>
      </HelmetProvider>
    );

    const freeLink = screen.getByRole("link", { name: /get started/i });
    expect(freeLink).toHaveAttribute("href", "/login?plan=khata_basic");
  });

  it("prefills Razorpay from authenticated merchant details without dummy values", async () => {
    let capturedRazorpayOptions: Record<string, any> | null = null;
    const openSpy = vi.fn();

    (window as any).Razorpay = class MockRazorpay {
      constructor(opts: Record<string, any>) {
        capturedRazorpayOptions = opts;
      }
      on() {}
      open() {
        openSpy();
      }
    };

    const currentUserMock = {
      uid: "usr_ananya",
      displayName: "Ananya Kapoor",
      email: "ananya@kapoorstores.in",
      phoneNumber: "9123456789",
      getIdToken: vi.fn().mockResolvedValue("mock-id-token"),
    };
    const authSpy = vi
      .spyOn(auth, "currentUser", "get")
      .mockReturnValue(currentUserMock as any);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          order_id: "order_real_123",
          amount: 29900,
          currency: "INR",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    render(
      <MemoryRouter>
        <RazorpayCheckoutButton
          planId="merchant_pro"
          sourceRoute="/pricing"
        />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole("button", { name: /upgrade to ₹299\/mo/i }));

    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledTimes(1);
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(capturedRazorpayOptions?.prefill).toEqual({
      name: "Ananya Kapoor",
      contact: "9123456789",
      email: "ananya@kapoorstores.in",
    });
    expect(capturedRazorpayOptions?.prefill?.email).not.toBe("merchant@example.com");
    expect(capturedRazorpayOptions?.prefill?.contact).not.toBe("9999999999");

    authSpy.mockRestore();
  });
});
