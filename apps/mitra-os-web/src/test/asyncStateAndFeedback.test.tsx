import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ToastProvider } from "../../components/ui/ToastProvider";

// --- Firebase / Firestore Mocks ---
const mockOnSnapshot = vi.fn();
const mockGetDocs = vi.fn();
const mockGetAggregateFromServer = vi.fn();
const mockDoc = vi.fn((_db: unknown, _col: string, id: string) => ({
  type: "document",
  path: `${_col}/${id}`,
}));
const mockCollection = vi.fn((parent: unknown, name?: string) => ({
  type: "collection",
  path: name ? `${(parent as { path?: string })?.path || ""}/${name}` : String(parent),
}));
const mockQuery = vi.fn((ref: unknown) => ({
  type: "query",
  path: (ref as { path?: string })?.path || "query",
}));
const mockWhere = vi.fn();
const mockLimit = vi.fn();
const mockOrderBy = vi.fn();
const mockStartAfter = vi.fn();
const mockCount = vi.fn(() => ({ type: "count" }));
const mockSum = vi.fn((field: string) => ({ type: "sum", field }));

const mockAuthState: {
  currentUser: {
    displayName?: string | null;
    email?: string | null;
    phoneNumber?: string | null;
  } | null;
} = {
  currentUser: null,
};

vi.mock("../../firebase", () => ({
  db: { __mockDb: true },
  auth: {
    get currentUser() {
      return mockAuthState.currentUser;
    },
  },
}));

vi.mock("firebase/firestore", () => ({
  doc: (...args: unknown[]) => mockDoc(...(args as [unknown, string, string])),
  collection: (...args: unknown[]) => mockCollection(...(args as [unknown, string?])),
  query: (...args: unknown[]) => mockQuery(...(args as [unknown])),
  where: (...args: unknown[]) => mockWhere(...args),
  limit: (...args: unknown[]) => mockLimit(...args),
  orderBy: (...args: unknown[]) => mockOrderBy(...args),
  startAfter: (...args: unknown[]) => mockStartAfter(...args),
  count: () => mockCount(),
  sum: (...args: unknown[]) => mockSum(...(args as [string])),
  getDocs: (...args: unknown[]) => mockGetDocs(...args),
  getAggregateFromServer: (...args: unknown[]) => mockGetAggregateFromServer(...args),
  onSnapshot: (...args: unknown[]) => mockOnSnapshot(...args),
}));

// --- Gemini Service Mocks ---
const mockGenerateAlertAction = vi.fn();
const mockGenerateMarketingContent = vi.fn();
const mockGenerateMarketingPoster = vi.fn();

vi.mock("../../services/geminiService", () => ({
  generateAlertAction: (...args: unknown[]) => mockGenerateAlertAction(...args),
  generateMarketingContent: (...args: unknown[]) => mockGenerateMarketingContent(...args),
  generateMarketingPoster: (...args: unknown[]) => mockGenerateMarketingPoster(...args),
}));

// --- Analytics Hook Mock ---
vi.mock("../../hooks/useAnalyticsEvent", () => ({
  useAnalyticsEvent: () => ({
    trackEvent: vi.fn(),
  }),
}));

// --- Recharts ResponsiveContainer Mock (jsdom has 0x0 layout) ---
vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof import("recharts")>("recharts");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="recharts-responsive">{children}</div>
    ),
  };
});

import { StoreDashboard } from "../../components/StoreDashboard";
import { OverviewModule } from "../../components/dashboard/OverviewModule";
import { AlertsModule } from "../../components/dashboard/AlertsModule";
import { MarketingQrModule } from "../../components/dashboard/MarketingQrModule";
import { AdminDashboard } from "../../components/AdminDashboard";
import {
  RazorpayCheckoutButton,
  resetRazorpayScriptLoader,
} from "../../components/RazorpayCheckoutButton";
import { useFirestoreSubscription } from "../../hooks/useFirestoreSubscription";

const renderWithToast = (ui: React.ReactElement) =>
  render(<ToastProvider>{ui}</ToastProvider>);

describe("useFirestoreSubscription", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("clears loading on Firestore error and recovers when retry() is called", async () => {
    const unsubscribe = vi.fn();
    let callCount = 0;

    mockOnSnapshot.mockImplementation(
      (_target: unknown, onNext: (snap: unknown) => void, onError: (err: Error) => void) => {
        callCount += 1;
        if (callCount === 1) {
          setTimeout(() => onError(new Error("Missing or insufficient permissions")), 0);
        } else {
          setTimeout(() => onNext({ docs: [{ id: "1", data: () => ({ name: "Ok" }) }] }), 0);
        }
        return unsubscribe;
      },
    );

    const Harness = () => {
      const { data, loading, error, retry } = useFirestoreSubscription<string[]>(
        () => ({ type: "query" } as never),
        {
          initialData: [],
          key: "test-sub",
          transform: (snap) =>
            (snap as { docs: Array<{ id: string }> }).docs.map((d) => d.id),
        },
      );
      return (
        <div>
          <span data-testid="loading">{String(loading)}</span>
          <span data-testid="error">{error?.message || ""}</span>
          <span data-testid="data">{data.join(",")}</span>
          <button onClick={retry}>Retry</button>
        </div>
      );
    };

    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
      expect(screen.getByTestId("error").textContent).toBe(
        "Missing or insufficient permissions",
      );
    });

    fireEvent.click(screen.getByText("Retry"));

    await waitFor(() => {
      expect(screen.getByTestId("error").textContent).toBe("");
      expect(screen.getByTestId("data").textContent).toBe("1");
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });
  });
});

describe("StoreDashboard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("preserves demo mode without attaching Firestore listeners", () => {
    renderWithToast(<StoreDashboard storeId="demo-mode" />);
    expect(
      screen.getByText("Sharma Kirana & General Store (Live Demo)"),
    ).toBeInTheDocument();
    expect(mockOnSnapshot).not.toHaveBeenCalled();
  });

  it("clears loading and shows ErrorBanner with working Retry Sync when Firestore fails", async () => {
    let attempt = 0;
    mockOnSnapshot.mockImplementation(
      (
        target: { type: string; path?: string },
        onNext: (snap: unknown) => void,
        onError: (err: Error) => void,
      ) => {
        attempt += 1;
        if (attempt <= 3) {
          setTimeout(() => onError(new Error("Firestore permission denied")), 0);
        } else if (target.type === "document") {
          setTimeout(
            () =>
              onNext({
                exists: () => true,
                id: "store-1",
                data: () => ({
                  name: "Gupta Kirana",
                  totalSales: 12000,
                  totalUdhaar: 1500,
                }),
              }),
            0,
          );
        } else {
          setTimeout(() => onNext({ docs: [] }), 0);
        }
        return vi.fn();
      },
    );

    renderWithToast(<StoreDashboard storeId="store-1" />);

    // Initially shows layout-matched skeleton loader
    expect(screen.getByLabelText("Loading Store Dashboard")).toBeInTheDocument();

    // Error clears loading and displays ErrorBanner with Retry Sync
    await waitFor(() => {
      expect(screen.getByText("Unable to sync live store data")).toBeInTheDocument();
      expect(screen.getByText("Firestore permission denied")).toBeInTheDocument();
    });

    const retryButtons = screen.getAllByRole("button", { name: /Retry Sync/i });
    fireEvent.click(retryButtons[0]);

    await waitFor(() => {
      expect(screen.getByText("Gupta Kirana")).toBeInTheDocument();
      expect(
        screen.queryByText("Unable to sync live store data"),
      ).not.toBeInTheDocument();
    });
  });

  it("renders guided EmptyState cards when transactions and customers are empty", async () => {
    mockOnSnapshot.mockImplementation(
      (target: { type: string }, onNext: (snap: unknown) => void) => {
        if (target.type === "document") {
          setTimeout(
            () =>
              onNext({
                exists: () => true,
                id: "store-empty",
                data: () => ({
                  name: "Fresh Kirana",
                  totalSales: 0,
                  totalUdhaar: 0,
                }),
              }),
            0,
          );
        } else {
          setTimeout(() => onNext({ docs: [] }), 0);
        }
        return vi.fn();
      },
    );

    renderWithToast(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <Routes>
          <Route path="/dashboard" element={<StoreDashboard storeId="store-empty" />}>
            <Route index element={<OverviewModule />} />
          </Route>
          <Route path="/whatsapp" element={<div>WhatsApp Live Desk</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("No transactions recorded yet")).toBeInTheDocument();
      expect(screen.getByText("No pending udhaar balances")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Open Live Desk" }));

    await waitFor(() => {
      expect(screen.getByText("WhatsApp Live Desk")).toBeInTheDocument();
    });
  });

  it("resets loading state and shows retryable inline errors when acrylic standee order fails", async () => {
    const originalFetch = global.fetch;
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Standee service unavailable" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "ord_retry_1",
            status: "created",
            message: "Acrylic standee order request submitted!",
          }),
          {
            status: 201,
            headers: { "content-type": "application/json" },
          },
        ),
      );

    try {
      mockOnSnapshot.mockImplementation(
        (target: { type: string }, onNext: (snap: unknown) => void) => {
          if (target.type === "document") {
            onNext({
              exists: () => true,
              id: "store-qr",
              data: () => ({ name: "AI Kirana", totalSales: 5000, totalUdhaar: 500 }),
            });
          } else {
            onNext({ docs: [] });
          }
          return vi.fn();
        },
      );

      const { unmount } = renderWithToast(
        <MemoryRouter initialEntries={["/dashboard/marketing"]}>
          <Routes>
            <Route path="/dashboard" element={<StoreDashboard storeId="store-qr" />}>
              <Route path="marketing" element={<MarketingQrModule />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );

      await waitFor(() => {
        expect(
          screen.getByRole("heading", { name: "AI Kirana" }),
        ).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole("button", { name: /Order Acrylic/i }));
      fireEvent.change(screen.getByPlaceholderText("9876543210"), {
        target: { value: "9876543210" },
      });

      // First attempt fails with inline alert banner
      fireEvent.click(
        screen.getByRole("button", { name: /Submit Order Request/i }),
      );
      await waitFor(() => {
        expect(screen.getByRole("alert")).toHaveTextContent(
          /Standee service unavailable/i,
        );
      });

      // Retry succeeds with inline confirmation banner
      fireEvent.click(
        screen.getByRole("button", { name: /Submit Order Request/i }),
      );
      await waitFor(() => {
        expect(screen.getByRole("status")).toHaveTextContent(
          /Acrylic standee order request submitted!/i,
        );
      });
      unmount();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it("resets loading state and shows retryable ErrorBanner when Gemini AI actions fail", async () => {
    mockGenerateAlertAction
      .mockRejectedValueOnce(new Error("Gemini quota exceeded"))
      .mockResolvedValueOnce("Namaste! Kripya udhaar clear karein.");
    mockGenerateMarketingContent
      .mockRejectedValueOnce(new Error("Marketing API offline"))
      .mockResolvedValueOnce("Diwali Dhamaka 20% Off!");
    mockGenerateMarketingPoster.mockRejectedValueOnce(
      new Error("Poster render failed"),
    );

    mockOnSnapshot.mockImplementation(
      (target: { type: string }, onNext: (snap: unknown) => void) => {
        if (target.type === "document") {
          onNext({
            exists: () => true,
            id: "store-ai",
            data: () => ({ name: "AI Kirana", totalSales: 5000, totalUdhaar: 500 }),
          });
        } else {
          onNext({ docs: [] });
        }
        return vi.fn();
      },
    );

    // 1. Smart Alerts modal error & retry on /dashboard/alerts
    const { unmount } = renderWithToast(
      <MemoryRouter initialEntries={["/dashboard/alerts"]}>
        <Routes>
          <Route path="/dashboard" element={<StoreDashboard storeId="store-ai" />}>
            <Route path="alerts" element={<AlertsModule />} />
            <Route path="marketing" element={<MarketingQrModule />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    const resolveButtons = screen.getAllByRole("button", {
      name: /RESOLVE & SEND/i,
    });
    fireEvent.click(resolveButtons[0]);

    await waitFor(() => {
      expect(screen.getByText("Could not generate reminder nudge")).toBeInTheDocument();
      expect(screen.getByText("Gemini quota exceeded")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));

    await waitFor(() => {
      expect(
        screen.getByText('"Namaste! Kripya udhaar clear karein."'),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Reject & Close" }));
    unmount();

    // 2. Marketing & QR text & poster errors + retry on /dashboard/marketing
    renderWithToast(
      <MemoryRouter initialEntries={["/dashboard/marketing"]}>
        <Routes>
          <Route path="/dashboard" element={<StoreDashboard storeId="store-ai" />}>
            <Route path="marketing" element={<MarketingQrModule />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "AI Kirana" }),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Write Text" }));

    await waitFor(() => {
      expect(screen.getByText("Marketing copy failed")).toBeInTheDocument();
      expect(screen.getByText("Marketing API offline")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));

    await waitFor(() => {
      expect(screen.getByText('"Diwali Dhamaka 20% Off!"')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "AI Poster" }));

    await waitFor(() => {
      expect(screen.getByText("Poster generation failed")).toBeInTheDocument();
      expect(screen.getByText("Poster render failed")).toBeInTheDocument();
    });
  });
});

describe("AdminDashboard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows skeleton loader then clears loading and renders ErrorBanner with Retry Sync on Firestore error", async () => {
    let call = 0;
    mockGetAggregateFromServer.mockResolvedValue({
      data: () => ({ totalStores: 0, totalSales: 0, totalUdhaar: 0 }),
    });
    mockGetDocs.mockImplementation(async () => {
      call += 1;
      if (call === 1) {
        throw new Error("Admin read denied");
      }
      return { docs: [] };
    });

    renderWithToast(<AdminDashboard />);
    expect(screen.getByLabelText("Loading Admin Dashboard")).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("Unable to sync platform stores")).toBeInTheDocument();
      expect(screen.getByText("Admin read denied")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Retry Sync" }));

    await waitFor(() => {
      expect(
        screen.queryByText("Unable to sync platform stores"),
      ).not.toBeInTheDocument();
      expect(screen.getByText("Super Admin")).toBeInTheDocument();
    });
  });
});

describe("RazorpayCheckoutButton", () => {
  const originalFetch = global.fetch;
  let alertSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    resetRazorpayScriptLoader();
    document
      .querySelectorAll('script[src="https://checkout.razorpay.com/v1/checkout.js"]')
      .forEach((el) => el.remove());
    mockAuthState.currentUser = null;
    alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
    delete (window as unknown as { Razorpay?: unknown }).Razorpay;
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    alertSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  const completeLeadCapture = async (amount: number, opts?: { name?: string; phone?: string; email?: string }) => {
    fireEvent.change(screen.getByLabelText(/your name/i), {
      target: { value: opts?.name ?? "Ramesh Merchant" },
    });
    fireEvent.change(screen.getByLabelText(/whatsapp number/i), {
      target: { value: opts?.phone ?? "9876543210" },
    });
    if (opts?.email) {
      fireEvent.change(screen.getByLabelText(/work email/i), {
        target: { value: opts.email },
      });
    }
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(`continue to pay ₹${amount}`, "i") }),
    );
  };

  it("fails cleanly without alert() when VITE_RAZORPAY_KEY_ID is missing", async () => {
    vi.stubEnv("VITE_RAZORPAY_KEY_ID", "");

    renderWithToast(<RazorpayCheckoutButton amount={999} planName="Pro" />);
    fireEvent.click(screen.getByRole("button", { name: "Subscribe ₹999/mo" }));

    await waitFor(() => {
      expect(screen.getByText("Checkout unavailable")).toBeInTheDocument();
    });
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("fails cleanly without alert() when window.Razorpay SDK is missing", async () => {
    vi.stubEnv("VITE_RAZORPAY_KEY_ID", "rzp_live_12345");
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          leadId: "DM-20261211-SDK01",
          referenceId: "DM-20261211-SDK01",
          webhookStatus: "delivered",
          message: "Saved",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      ),
    );

    renderWithToast(<RazorpayCheckoutButton amount={999} planName="Pro" />);
    fireEvent.click(screen.getByRole("button", { name: "Subscribe ₹999/mo" }));
    await completeLeadCapture(999);

    await waitFor(() => {
      expect(
        document.querySelector(
          'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
        ),
      ).not.toBeNull();
    });
    const script = document.querySelector(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
    );
    // Script loads without initializing window.Razorpay
    script!.dispatchEvent(new Event("load"));

    await waitFor(() => {
      expect(screen.getByText("Checkout failed")).toBeInTheDocument();
      expect(
        screen.getAllByText(/Razorpay checkout SDK failed to initialize/i).length,
      ).toBeGreaterThan(0);
    });
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("handles non-JSON HTTP error responses cleanly without SyntaxError or alert()", async () => {
    vi.stubEnv("VITE_RAZORPAY_KEY_ID", "rzp_live_12345");
    (window as unknown as { Razorpay?: unknown }).Razorpay = vi.fn();

    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/leads") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              success: true,
              leadId: "DM-20261211-ERR01",
              referenceId: "DM-20261211-ERR01",
              webhookStatus: "delivered",
              message: "Saved",
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response("<html><body>502 Bad Gateway</body></html>", {
          status: 502,
          headers: { "content-type": "text/html" },
        }),
      );
    });

    renderWithToast(<RazorpayCheckoutButton amount={999} planName="Pro" />);
    fireEvent.click(screen.getByRole("button", { name: "Subscribe ₹999/mo" }));
    await completeLeadCapture(999);

    await waitFor(() => {
      expect(screen.getByText("Checkout failed")).toBeInTheDocument();
      expect(
        screen.getAllByText(/Subscription creation failed \(HTTP 502\)/i).length,
      ).toBeGreaterThan(0);
    });
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("populates prefill from captured lead details and auth.currentUser fallback without alert()", async () => {
    vi.stubEnv("VITE_RAZORPAY_KEY_ID", "rzp_live_12345");

    const capturedOptions: Array<Record<string, unknown>> = [];
    const openMock = vi.fn();
    const onMock = vi.fn();

    (window as unknown as { Razorpay?: unknown }).Razorpay = vi.fn(
      function (this: unknown, opts: Record<string, unknown>) {
        capturedOptions.push(opts);
        return { open: openMock, on: onMock };
      },
    );

    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/leads") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              success: true,
              leadId: "DM-20261211-PAY02",
              referenceId: "DM-20261211-PAY02",
              webhookStatus: "delivered",
              message: "Saved",
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url === "/api/create-subscription") {
        return Promise.resolve(
          new Response(
            JSON.stringify({ subscription_id: "sub_123", amount: 99900, currency: "INR" }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    // 1. Unauthenticated: prefill uses real captured lead details (no Demo Merchant)
    const { unmount } = renderWithToast(
      <RazorpayCheckoutButton amount={999} planName="Pro" />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Subscribe ₹999/mo" }));
    await completeLeadCapture(999, { name: "Ramesh Kirana", phone: "9876543210" });

    await waitFor(() => {
      expect(openMock).toHaveBeenCalledTimes(1);
    });
    expect(capturedOptions[0].key).toBe("rzp_live_12345");
    expect(capturedOptions[0].prefill).toEqual({
      name: "Ramesh Kirana",
      contact: "9876543210",
    });

    // Simulate payment verification callback -> toast success without alert()
    await act(async () => {
      const handler = capturedOptions[0].handler as (res: Record<string, string>) => Promise<void>;
      await handler({
        razorpay_payment_id: "pay_1",
        razorpay_subscription_id: "sub_123",
        razorpay_signature: "sig_1",
      });
    });

    await waitFor(() => {
      expect(screen.getByText("Subscription activated")).toBeInTheDocument();
    });
    expect(alertSpy).not.toHaveBeenCalled();

    unmount();

    // 2. Authenticated via auth.currentUser: email falls back to auth.currentUser when omitted in modal
    mockAuthState.currentUser = {
      displayName: "Amit Sharma",
      email: "amit@sharmakirana.in",
      phoneNumber: "+919876543210",
    };

    renderWithToast(<RazorpayCheckoutButton amount={1499} planName="Growth" />);
    fireEvent.click(screen.getByRole("button", { name: "Subscribe ₹1499/mo" }));
    await completeLeadCapture(1499, { name: "Amit Sharma", phone: "9876543210" });

    await waitFor(() => {
      expect(openMock).toHaveBeenCalledTimes(2);
    });
    expect(capturedOptions[1].prefill).toEqual({
      name: "Amit Sharma",
      email: "amit@sharmakirana.in",
      contact: "9876543210",
    });
    expect(alertSpy).not.toHaveBeenCalled();
  });
});
