import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import express from "express";
import http from "http";

const mockGetIdToken = vi.fn(async () => "mock-firebase-id-token");

vi.mock("../../firebase", () => ({
  auth: {
    get currentUser() {
      return {
        uid: "merchant-1",
        getIdToken: mockGetIdToken,
      };
    },
  },
  db: {},
}));

vi.mock("firebase/auth", async () => {
  const actual = await vi.importActual<typeof import("firebase/auth")>("firebase/auth");
  return {
    ...actual,
    onAuthStateChanged: (_auth: unknown, cb: (user: null) => void) => {
      cb(null);
      return () => {};
    },
  };
});

vi.mock("../../services/memoryService", () => ({
  memoryService: {
    getContext: vi.fn(async () => ["prefers Amul Milk"]),
    remember: vi.fn(async () => undefined),
  },
}));

import * as geminiService from "../../services/geminiService";
import { createAiProxyRouter } from "../../server/aiProxy";
import App from "../../App";
import { LoginPage } from "../../components/LoginPage";
import { AuthSessionProvider } from "../../contexts/AuthSessionContext";

describe("apps/mitra-os-web security hardening", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    localStorage.clear();
    mockGetIdToken.mockClear();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("removes the public SuperAdmin demo button from LoginPage", () => {
    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={["/login"]}>
          <AuthSessionProvider>
            <LoginPage />
          </AuthSessionProvider>
        </MemoryRouter>
      </HelmetProvider>
    );

    expect(screen.getByText(/Launch Demo Merchant Dashboard/i)).toBeInTheDocument();
    expect(screen.queryByText(/SuperAdmin & Engineering Bible/i)).not.toBeInTheDocument();
  });

  it.each(["/admin", "/bible", "/engineering-bible", "/seo-dashboard"])(
    "redirects away from %s when localStorage.dm_demo_auth has role=superadmin without Firebase Auth",
    async (protectedPath) => {
      localStorage.setItem(
        "dm_demo_auth",
        JSON.stringify({
          authenticated: true,
          role: "superadmin",
          storeId: "sharma-kirana-demo",
        })
      );

      render(
        <HelmetProvider>
          <MemoryRouter initialEntries={[protectedPath]}>
            <App />
          </MemoryRouter>
        </HelmetProvider>
      );

      await waitFor(() => {
        expect(screen.getByText(/DukaanMitra Merchant Portal/i)).toBeInTheDocument();
      });
    }
  );

  it("routes all 12 geminiService functions through /api/ai/* with Bearer token", async () => {
    const calledUrls: string[] = [];
    global.fetch = vi.fn(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input);
      calledUrls.push(url);
      expect(init?.method).toBe("POST");
      expect((init?.headers as Record<string, string>)?.Authorization).toBe(
        "Bearer mock-firebase-id-token"
      );

      const responses: Record<string, unknown> = {
        "/api/ai/route-message": {
          intent: "ORDER",
          confidence: 0.95,
          reasoning: "Order request",
          suggestedAgent: "Sales",
        },
        "/api/ai/chat-v2": { text: "Namaste! Order noted." },
        "/api/ai/extract-memories": {
          memories: [{ type: "preference", relationship: "prefers", target: "Amul Milk" }],
        },
        "/api/ai/parse-message": {
          action: "add_entry",
          confidence: 0.9,
          user_message: "Parsed",
          strategic_intent: "Log",
          logic_trace: ["OK"],
        },
        "/api/ai/smart-suggestions": { suggestions: ["Rahul 500"] },
        "/api/ai/marketing-content": { text: "Diwali Sale!" },
        "/api/ai/marketing-poster": { imageDataUrl: "data:image/png;base64,abc" },
        "/api/ai/alert-action": { text: "Send reminder" },
        "/api/ai/daily-blogs": { blogs: [] },
        "/api/ai/seo-content": { title: "Kirana SEO", content: "<p>Hi</p>", meta: "Meta" },
        "/api/ai/search-grounding": { text: "Answer", links: [] },
        "/api/ai/landing-page": { code: "export default function Page() { return null; }" },
      };

      return {
        ok: true,
        status: 200,
        json: async () => responses[url] ?? {},
      } as Response;
    }) as typeof fetch;

    await geminiService.routeMessage("2kg sugar", "store-1");
    await geminiService.generateV2Response("price of milk?", "store-1", "Ramesh");
    await geminiService.extractMemories("store-1", "Ramesh", "milk", "noted");
    await geminiService.parseMessage("Rahul 500", undefined, 0);
    await geminiService.getSmartSuggestions([]);
    await geminiService.generateMarketingContent("offer", "10% off");
    await geminiService.generateMarketingPoster("Diwali sale");
    await geminiService.generateAlertAction("Low stock", "Sugar low");
    await geminiService.generateDailyBlogs();
    await geminiService.generateSEOContent("kirana app");
    await geminiService.searchGroundingQuery("gst rules");
    await geminiService.generateLandingPage({
      product: "DukaanMitra",
      tagline: "AI Munim",
      audience: "Kirana",
      painPoint: "Manual khata",
      benefit: "Automated khata",
      pricing: "299",
      style: "dark-saas",
      framework: "PAS",
    });

    const expectedEndpoints = [
      "/api/ai/route-message",
      "/api/ai/chat-v2",
      "/api/ai/extract-memories",
      "/api/ai/parse-message",
      "/api/ai/smart-suggestions",
      "/api/ai/marketing-content",
      "/api/ai/marketing-poster",
      "/api/ai/alert-action",
      "/api/ai/daily-blogs",
      "/api/ai/seo-content",
      "/api/ai/search-grounding",
      "/api/ai/landing-page",
    ];
    for (const endpoint of expectedEndpoints) {
      expect(calledUrls).toContain(endpoint);
    }
  });

  it("enforces auth, payload limits, and rate limits on Express /api/ai/* proxy", async () => {
    const mockAi = {
      models: {
        generateContent: vi.fn(async () => ({
          text: JSON.stringify({
            intent: "ORDER",
            confidence: 0.99,
            reasoning: "Order",
            suggestedAgent: "Sales",
          }),
        })),
      },
    } as unknown as NonNullable<Parameters<typeof createAiProxyRouter>[0]>["aiClient"];

    const app = express();
    app.use(
      "/api/ai",
      createAiProxyRouter({
        aiClient: mockAi,
        verifyToken: async (token) => {
          if (token === "valid-token") return { uid: "uid-1", email: "shop@example.com" };
          throw new Error("Invalid");
        },
        rateLimitMax: 2,
        rateLimitWindowMs: 60_000,
        payloadLimit: "1kb",
      })
    );

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Missing token -> 401
      const unauthed = await originalFetch(`${baseUrl}/api/ai/route-message`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hello" }),
      });
      expect(unauthed.status).toBe(401);

      // 2. Oversized payload -> 413
      const oversized = await originalFetch(`${baseUrl}/api/ai/route-message`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer valid-token",
        },
        body: JSON.stringify({ text: "x".repeat(2048) }),
      });
      expect(oversized.status).toBe(413);

      // 3. Valid requests up to rateLimitMax -> 200, then 429
      const ok1 = await originalFetch(`${baseUrl}/api/ai/route-message`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer valid-token",
        },
        body: JSON.stringify({ text: "sugar 50" }),
      });
      expect(ok1.status).toBe(200);

      const ok2 = await originalFetch(`${baseUrl}/api/ai/route-message`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer valid-token",
        },
        body: JSON.stringify({ text: "milk 60" }),
      });
      expect(ok2.status).toBe(200);

      const limited = await originalFetch(`${baseUrl}/api/ai/route-message`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer valid-token",
        },
        body: JSON.stringify({ text: "tea 30" }),
      });
      expect(limited.status).toBe(429);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
