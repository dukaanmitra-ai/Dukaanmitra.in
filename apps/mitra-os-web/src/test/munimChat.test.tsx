import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import {
  processMunimChat,
  MAX_HISTORY_TURNS,
  extractHistoryContents,
} from "../../server/munimChat";
import { WhatsAppSimulation } from "../../components/WhatsAppSimulation";
import { StoreDashboard } from "../../components/StoreDashboard";
import { OverviewModule } from "../../components/dashboard/OverviewModule";
import {
  getDemoLedgerSnapshot,
  resetDemoLedger,
} from "../../services/demoLedgerStore";
import App from "../../App";

describe("POST /api/munim/chat server handler (processMunimChat)", () => {
  it("validates payload strictly with zod and rejects empty messages", async () => {
    const res = await processMunimChat({ message: "   ", storeId: "demo-mode" });
    expect(res.status).toBe(400);
    expect("code" in res.body && res.body.code).toBe("VALIDATION_ERROR");
  });

  it("caps conversation history to the last 12 turns and extracts text from parts", async () => {
    const history = Array.from({ length: 18 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "model") as "user" | "model",
      parts: [{ text: `Turn ${i + 1}` }],
    }));

    const extracted = extractHistoryContents(history);
    expect(extracted).toHaveLength(MAX_HISTORY_TURNS);
    expect(extracted[0].parts[0].text).toBe("Turn 7");
    expect(extracted[extracted.length - 1].parts[0].text).toBe("Turn 18");

    const generateContent = vi.fn().mockResolvedValue({
      text: JSON.stringify({
        reply: "Got it! Please confirm this sale entry for Ramesh:",
        triage: {
          intent: "ORDER",
          confidence: 0.96,
          reasoning: "Merchant logged a milk sale.",
          suggestedAgent: "SalesAgent",
        },
        parsedTransaction: {
          type: "sale",
          amount: 120,
          customerName: "Ramesh",
          items: "2L Milk",
        },
      }),
    });

    const result = await processMunimChat(
      {
        message: "Sent 2L milk to Ramesh for 120",
        storeId: "sharma-kirana-demo",
        history,
      },
      { aiClient: { models: { generateContent } }, model: "gemini-2.5-flash" },
    );

    expect(result.status).toBe(200);
    expect(generateContent).toHaveBeenCalledTimes(1);
    const callArg = generateContent.mock.calls[0][0];
    expect(callArg.model).toBe("gemini-2.5-flash");
    // 12 capped history turns + 1 current message
    expect(callArg.contents).toHaveLength(13);
    expect(callArg.contents[0].parts[0].text).toBe("Turn 7");
    expect(result.body).toEqual({
      reply: "Got it! Please confirm this sale entry for Ramesh:",
      triage: {
        intent: "ORDER",
        confidence: 0.96,
        reasoning: "Merchant logged a milk sale.",
        suggestedAgent: "SalesAgent",
      },
      parsedTransaction: {
        type: "sale",
        amount: 120,
        customerName: "Ramesh",
        items: "2L Milk",
        description: "2L Milk",
      },
    });
  });

  it("returns 503 when GEMINI_API_KEY is missing", async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const res = await processMunimChat({
        message: "Hello",
        storeId: "demo-mode",
      });
      expect(res.status).toBe(503);
      expect("code" in res.body && res.body.code).toBe("AI_NOT_CONFIGURED");
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });
});

describe("WhatsAppSimulation & StoreDashboard end-to-end flow", () => {
  beforeEach(() => {
    resetDemoLedger();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders inline confirmation card, logs confirmed sale to demo ledger, and updates StoreDashboard", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          reply: "Got it! Please confirm this sale entry for Ramesh:",
          triage: {
            intent: "ORDER",
            confidence: 0.97,
            reasoning: "Sale logged",
            suggestedAgent: "SalesAgent",
          },
          parsedTransaction: {
            type: "sale",
            amount: 120,
            customerName: "Ramesh",
            items: "2L Milk",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const beforeSales = getDemoLedgerSnapshot().store.totalSales;

    render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <div>
          <WhatsAppSimulation storeId="sharma-kirana-demo" />
          <Routes>
            <Route
              path="/dashboard"
              element={<StoreDashboard storeId="sharma-kirana-demo" />}
            >
              <Route index element={<OverviewModule />} />
            </Route>
          </Routes>
        </div>
      </MemoryRouter>,
    );

    const input = screen.getByPlaceholderText(/Type your command/i);
    fireEvent.change(input, {
      target: { value: "Sent 2L milk to Ramesh for 120" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Send message/i }));

    await waitFor(() => {
      expect(
        screen.getByTestId("transaction-confirmation-card"),
      ).toBeInTheDocument();
    });

    expect(screen.getByText("₹120")).toBeInTheDocument();
    expect(screen.getByText("Ramesh")).toBeInTheDocument();
    expect(screen.getByText("2L Milk")).toBeInTheDocument();

    // Unconfirmed transaction must NOT update ledger automatically
    expect(getDemoLedgerSnapshot().store.totalSales).toBe(beforeSales);

    // Confirm & Log
    fireEvent.click(screen.getByRole("button", { name: /Confirm & Log/i }));

    await waitFor(() => {
      expect(screen.getByTestId("transaction-logged-badge")).toBeInTheDocument();
    });

    // Verify demoLedgerStore and StoreDashboard updated
    expect(getDemoLedgerSnapshot().store.totalSales).toBe(beforeSales + 120);
    await waitFor(() => {
      expect(screen.getByText("+₹120")).toBeInTheDocument();
      expect(screen.getByText(/sale [·•] Ramesh/i)).toBeInTheDocument();
    });
  });

  it("blocks duplicate submissions via Enter or Send while isTyping is true", async () => {
    let resolveFetch!: (value: Response) => void;
    const pendingPromise = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const fetchMock = vi.fn().mockReturnValue(pendingPromise);
    vi.stubGlobal("fetch", fetchMock);

    render(<WhatsAppSimulation storeId="demo-mode" />);

    const input = screen.getByPlaceholderText(
      /Type your command/i,
    ) as HTMLInputElement;
    const sendButton = screen.getByRole("button", {
      name: /Send message/i,
    }) as HTMLButtonElement;

    fireEvent.change(input, { target: { value: "Sent 2L milk to Ramesh for 120" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(input.disabled).toBe(true);
    expect(sendButton.disabled).toBe(true);

    // Attempt duplicate Enter and Send clicks while loading
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(sendButton);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch(
      new Response(
        JSON.stringify({
          reply: "Logged!",
          triage: {
            intent: "GENERAL",
            confidence: 0.9,
            reasoning: "ok",
            suggestedAgent: "General",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await waitFor(() => {
      expect(input.disabled).toBe(false);
    });
  });

  it("shows specific error copy and a working Retry button without duplicating user bubbles", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            reply: "Recovered! Please confirm Ramesh's entry:",
            triage: {
              intent: "ORDER",
              confidence: 0.95,
              reasoning: "Sale",
              suggestedAgent: "SalesAgent",
            },
            parsedTransaction: {
              type: "sale",
              amount: 120,
              customerName: "Ramesh",
              items: "2L Milk",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    render(<WhatsAppSimulation storeId="demo-mode" />);

    const input = screen.getByPlaceholderText(/Type your command/i);
    fireEvent.change(input, {
      target: { value: "Sent 2L milk to Ramesh for 120" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Send message/i }));

    await waitFor(() => {
      expect(screen.getByText(/Network error/i)).toBeInTheDocument();
    });

    const retryBtn = screen.getByRole("button", { name: /Retry/i });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(
        screen.getByText(/Recovered! Please confirm Ramesh's entry:/i),
      ).toBeInTheDocument();
    });

    // User bubble must appear exactly once (not duplicated on Retry)
    const userBubbles = screen.getAllByText("Sent 2L milk to Ramesh for 120");
    expect(userBubbles).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("/whatsapp route instant demo reload", () => {
  beforeEach(() => {
    localStorage.setItem(
      "dm_demo_auth",
      JSON.stringify({
        authenticated: true,
        role: "merchant",
        storeId: "sharma-kirana-demo",
      }),
    );
  });

  afterEach(() => {
    localStorage.removeItem("dm_demo_auth");
  });

  it("renders WhatsAppSimulation immediately without hanging on Synchronizing Data", async () => {
    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={["/whatsapp"]}>
          <App />
        </MemoryRouter>
      </HelmetProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByPlaceholderText(/Type your command/i),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(/Synchronizing Data/i)).not.toBeInTheDocument();
  });
});
