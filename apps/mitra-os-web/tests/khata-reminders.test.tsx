import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";
import {
  buildHinglishReminderMessage,
  buildWaMeLink,
  dispatchWhatsAppReminder,
  normalizeIndianPhone,
} from "../lib/whatsappReminder";

vi.mock("../services/storeService", () => ({
  logTransaction: vi.fn(),
}));

vi.mock("../services/geminiService", () => ({
  routeMessage: vi.fn(),
  parseMessage: vi.fn(),
  generateV2Response: vi.fn(),
  generateAlertAction: vi.fn(),
  generateMarketingContent: vi.fn(),
  generateMarketingPoster: vi.fn(),
}));

vi.mock("../hooks/useAnalyticsEvent", () => ({
  useAnalyticsEvent: () => ({ trackEvent: vi.fn() }),
}));

import { StoreDashboard } from "../components/StoreDashboard";
import { WhatsAppSimulation } from "../components/WhatsAppSimulation";
import { logTransaction } from "../services/storeService";
import { parseMessage, routeMessage } from "../services/geminiService";

describe("WhatsApp Reminder Helpers", () => {
  it("normalizes 10-digit Indian phone numbers with 91 prefix", () => {
    expect(normalizeIndianPhone("9876543210")).toBe("919876543210");
    expect(normalizeIndianPhone("+91 98765-43210")).toBe("919876543210");
  });

  it("builds Hinglish reminder with balance and UPI link", () => {
    const msg = buildHinglishReminderMessage({
      customerName: "Ramesh Singh",
      storeName: "Sharma Kirana & General Store (Live Demo)",
      balance: 2500,
      upiVpa: "shop@upi",
    });
    expect(msg).toContain("Ramesh Singh");
    expect(msg).toContain("₹2,500");
    expect(msg).toContain("upi://pay?pa=shop%40upi");
    expect(msg).toContain("am=2500");

    const waUrl = buildWaMeLink("9876543210", msg);
    expect(waUrl.startsWith("https://wa.me/919876543210?text=")).toBe(true);
  });

  it("posts to OpenWA /whatsapp/openwa/send when OpenWA is active", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await dispatchWhatsAppReminder({
      phone: "9876543210",
      message: "Test reminder",
      openWaBaseUrl: "http://localhost:3000",
      openWaActive: true,
    });

    expect(res.channel).toBe("openwa");
    expect(res.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:3000/whatsapp/openwa/send",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          to: "919876543210",
          message: "Test reminder",
          session: "default",
        }),
      }),
    );

    vi.unstubAllGlobals();
  });
});

describe("StoreDashboard Udhaar Balance & Reminders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("displays cust.balance (₹2,500) instead of cust.totalLTV (₹4,500) and wires Send Reminder + Remind All", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

    render(<StoreDashboard storeId="demo-mode" />);

    // Ramesh Singh shows ₹2,500 (balance), NOT ₹4,500 (totalLTV)
    expect(screen.getByText("Ramesh Singh")).toBeTruthy();
    expect(screen.getByText("₹2,500")).toBeTruthy();
    expect(screen.queryByText("₹4,500")).toBeNull();

    // Clicking Send Reminder launches wa.me/919876543210 with ₹2,500 and UPI link
    const sendButtons = screen.getAllByRole("button", { name: /send reminder/i });
    fireEvent.click(sendButtons[0]);

    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledTimes(1);
    });
    const launchedUrl = openSpy.mock.calls[0][0] as string;
    expect(launchedUrl).toContain("https://wa.me/919876543210?text=");
    expect(decodeURIComponent(launchedUrl)).toContain("₹2,500");
    expect(decodeURIComponent(launchedUrl)).toContain("upi://pay?pa=shop%40upi");

    // Clicking Remind All opens the WhatsApp Reminder Review drawer
    fireEvent.click(screen.getByRole("button", { name: /remind all/i }));
    expect(screen.getByText("WhatsApp Reminder Review")).toBeTruthy();

    const editor = screen.getByLabelText(/message preview/i) as HTMLTextAreaElement;
    expect(editor.value).toContain("₹2,500");
    expect(editor.value).toContain("upi://pay?pa=shop%40upi");

    // Can edit reminder text and send to Suresh Kumar from the drawer
    fireEvent.click(screen.getByText("₹1,500 due"));
    await waitFor(() => {
      expect(editor.value).toContain("Suresh Kumar");
      expect(editor.value).toContain("₹1,500");
    });

    const openWaBtn = screen.getByRole("button", { name: /open whatsapp/i });
    fireEvent.click(openWaBtn);

    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledTimes(2);
    });
    const sureshUrl = openSpy.mock.calls[1][0] as string;
    expect(sureshUrl).toContain("https://wa.me/919876543211?text=");

    openSpy.mockRestore();
  });
});

describe("WhatsAppSimulation Persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls parseMessage and logTransaction for 'Ramesh 500 udhaar chini' and shows Saved to Khata badge", async () => {
    vi.mocked(routeMessage).mockResolvedValue({
      intent: "CREDIT",
      confidence: 0.95,
      reasoning: "Udhaar entry",
      suggestedAgent: "UdhaarAgent",
    });
    vi.mocked(parseMessage).mockResolvedValue({
      action: "add_entry",
      customer_name: "Ramesh",
      amount: 500,
      items: "chini",
      confidence: 0.96,
      user_message: "Ramesh ka ₹500 udhaar (chini) save ho gaya.",
      strategic_intent: "udhaar",
      logic_trace: ["PARSED_UDHAAR"],
    });
    vi.mocked(logTransaction).mockResolvedValue(undefined);

    render(<WhatsAppSimulation storeId="store-123" />);

    const input = screen.getByPlaceholderText(/type your command/i);
    fireEvent.change(input, { target: { value: "Ramesh 500 udhaar chini" } });
    fireEvent.keyPress(input, { key: "Enter", code: "Enter", charCode: 13 });

    await waitFor(() => {
      expect(parseMessage).toHaveBeenCalledWith("Ramesh 500 udhaar chini");
      expect(logTransaction).toHaveBeenCalledWith(
        "store-123",
        expect.objectContaining({
          type: "udhaar",
          customerName: "Ramesh",
          amount: 500,
        }),
      );
    });

    expect(screen.getByTestId("saved-to-khata-badge")).toBeTruthy();
  });

  it("never shows Saved to Khata badge if logTransaction rejects", async () => {
    vi.mocked(routeMessage).mockResolvedValue({
      intent: "CREDIT",
      confidence: 0.95,
      reasoning: "Udhaar entry",
      suggestedAgent: "UdhaarAgent",
    });
    vi.mocked(parseMessage).mockResolvedValue({
      action: "add_entry",
      customer_name: "Ramesh",
      amount: 500,
      items: "chini",
      confidence: 0.96,
      user_message: "Ramesh ka ₹500 udhaar save ho gaya.",
      strategic_intent: "udhaar",
      logic_trace: [],
    });
    vi.mocked(logTransaction).mockRejectedValue(new Error("Firestore write failed"));

    render(<WhatsAppSimulation storeId="store-123" />);

    const input = screen.getByPlaceholderText(/type your command/i);
    fireEvent.change(input, { target: { value: "Ramesh 500 udhaar chini" } });
    fireEvent.keyPress(input, { key: "Enter", code: "Enter", charCode: 13 });

    await waitFor(() => {
      expect(screen.getByText(/could not save this entry to khata/i)).toBeTruthy();
    });
    expect(screen.queryByTestId("saved-to-khata-badge")).toBeNull();
  });
});
