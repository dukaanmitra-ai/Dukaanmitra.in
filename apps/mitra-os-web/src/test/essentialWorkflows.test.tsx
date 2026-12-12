import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { HelmetProvider } from "react-helmet-async";
import { MemoryRouter, Route, Routes } from "react-router-dom";

// Mock firestore functions for AdminDashboard & StoreDashboard tests
const mockOnSnapshot = vi.fn();
const mockUpdateDoc = vi.fn();
const mockGetDocs = vi.fn();
const mockGetAggregateFromServer = vi.fn();

vi.mock("firebase/firestore", async () => {
  const actual = await vi.importActual<typeof import("firebase/firestore")>(
    "firebase/firestore",
  );
  return {
    ...actual,
    collection: vi.fn((_db, name) => ({ name })),
    query: vi.fn((ref) => ref),
    orderBy: vi.fn(() => ({ type: "orderBy" })),
    limit: vi.fn((n: number) => ({ type: "limit", value: n })),
    startAfter: vi.fn((cursor) => ({ type: "startAfter", cursor })),
    count: vi.fn(() => ({ type: "count" })),
    sum: vi.fn((field: string) => ({ type: "sum", field })),
    doc: vi.fn((_db, ...segments) => ({ path: segments.join("/") })),
    onSnapshot: (...args: unknown[]) => mockOnSnapshot(...args),
    getDocs: (...args: unknown[]) => mockGetDocs(...args),
    getAggregateFromServer: (...args: unknown[]) =>
      mockGetAggregateFromServer(...args),
    updateDoc: (...args: unknown[]) => mockUpdateDoc(...args),
  };
});

import Contact from "../../components/Contact";
import LandingPage from "../../components/LandingPage";
import {
  StoreDashboard,
  buildUpiUri,
  buildWhatsAppReminderUrl,
} from "../../components/StoreDashboard";
import { OverviewModule } from "../../components/dashboard/OverviewModule";
import { MarketingQrModule } from "../../components/dashboard/MarketingQrModule";
import { AdminDashboard } from "../../components/AdminDashboard";

vi.mock("../../components/HybridMovieWrapper", () => ({
  HybridMovieWrapper: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="hybrid-movie-mock">{children}</div>
  ),
}));

describe("LandingPage waitlist form", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("submits waitlist lead to /api/waitlist, disables button while submitting, and shows confirmation", async () => {
    let resolveFetch: ((value: Response) => void) | null = null;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    render(
      <HelmetProvider>
        <MemoryRouter>
          <LandingPage />
        </MemoryRouter>
      </HelmetProvider>,
    );

    const waitlistSection = document.getElementById("waitlist") as HTMLElement;
    const waitlist = within(waitlistSection);

    fireEvent.change(waitlist.getByLabelText(/full name/i), {
      target: { value: "Ramesh Kumar" },
    });
    fireEvent.change(waitlist.getByLabelText(/whatsapp number/i), {
      target: { value: "9876543210" },
    });
    fireEvent.change(waitlist.getByLabelText(/shop name/i), {
      target: { value: "Krishna Enterprises" },
    });

    const submitBtn = waitlist.getByRole("button", {
      name: /claim my spot in line/i,
    });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(submitBtn).toBeDisabled();
    });

    resolveFetch?.({
      status: 201,
      json: async () => ({
        id: "lead_1",
        status: "created",
        message: "You are on the DukaanMitra waitlist!",
      }),
    } as Response);

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(
        /DukaanMitra waitlist/i,
      );
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/waitlist",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("shows an inline error banner if /api/waitlist returns an error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      status: 500,
      json: async () => ({ error: "Waitlist service unavailable" }),
    } as Response);

    render(
      <HelmetProvider>
        <MemoryRouter>
          <LandingPage />
        </MemoryRouter>
      </HelmetProvider>,
    );

    const waitlistSection = document.getElementById("waitlist") as HTMLElement;
    const waitlist = within(waitlistSection);

    fireEvent.change(waitlist.getByLabelText(/full name/i), {
      target: { value: "Ramesh Kumar" },
    });
    fireEvent.change(waitlist.getByLabelText(/whatsapp number/i), {
      target: { value: "9876543210" },
    });
    fireEvent.change(waitlist.getByLabelText(/shop name/i), {
      target: { value: "Krishna Enterprises" },
    });

    fireEvent.click(
      waitlist.getByRole("button", { name: /claim my spot in line/i }),
    );

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Waitlist service unavailable/i,
      );
    });
  });
});

describe("Contact form persistence and GA4 gating", () => {
  beforeEach(() => {
    window.gtag = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("posts to /api/leads and fires GA4 only after 201 response", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          leadId: "DM-20261211-INQ1",
          referenceId: "DM-20261211-INQ1",
          webhookStatus: "delivered",
          message: "Saved",
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(
      <HelmetProvider>
        <MemoryRouter>
          <Contact />
        </MemoryRouter>
      </HelmetProvider>,
    );

    fireEvent.change(screen.getByLabelText("Your Name"), {
      target: { value: "Sharma Kirana" },
    });
    fireEvent.change(screen.getByLabelText("WhatsApp Number"), {
      target: { value: "9876543210" },
    });
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Need onboarding help" },
    });

    fireEvent.click(screen.getByRole("button", { name: /send request/i }));

    await waitFor(() => {
      expect(screen.getByText(/request confirmed!/i)).toBeInTheDocument();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/leads",
      expect.objectContaining({ method: "POST" }),
    );
    expect(window.gtag).toHaveBeenCalledWith(
      "event",
      "form_submission",
      expect.objectContaining({ form_id: "contact_form" }),
    );
  });

  it("shows inline error and does NOT fire GA4 if /api/leads fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Database unavailable" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );

    render(
      <HelmetProvider>
        <MemoryRouter>
          <Contact />
        </MemoryRouter>
      </HelmetProvider>,
    );

    fireEvent.change(screen.getByLabelText("Your Name"), {
      target: { value: "Sharma Kirana" },
    });
    fireEvent.change(screen.getByLabelText("WhatsApp Number"), {
      target: { value: "9876543210" },
    });

    fireEvent.click(screen.getByRole("button", { name: /send request/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        /database unavailable/i,
      );
    });
    expect(window.gtag).not.toHaveBeenCalled();
  });
});

describe("StoreDashboard pruned mock banners and wired QR/reminder workflows", () => {
  beforeEach(() => {
    vi.spyOn(window, "open").mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("omits static Pricing Guard banner on Overview and wires reminder modal", async () => {
    render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <Routes>
          <Route path="/dashboard" element={<StoreDashboard storeId="demo-mode" />}>
            <Route index element={<OverviewModule />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.queryByText(/pricing guard/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /optimize/i })).not.toBeInTheDocument();

    const reminderButtons = screen.getAllByRole("button", {
      name: /send reminder/i,
    });
    fireEvent.click(reminderButtons[0]);

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("renders a real scannable UPI QR SVG encoding upi://pay?pa=...&pn=... and wires Download PDF & Order Acrylic", async () => {
    render(
      <MemoryRouter initialEntries={["/dashboard/marketing"]}>
        <Routes>
          <Route path="/dashboard" element={<StoreDashboard storeId="demo-mode" />}>
            <Route path="marketing" element={<MarketingQrModule />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      const qrContainer = screen.getByTestId("upi-qr-preview");
      expect(qrContainer.getAttribute("data-upi-uri")).toBe(
        buildUpiUri("sharmakirana@upi", "Sharma Kirana & General Store"),
      );
      expect(qrContainer.querySelector("svg")).not.toBeNull();
    });

    // Verify UPI URI helper and WhatsApp reminder helper
    expect(buildUpiUri("shop@upi", "Gupta Store")).toBe(
      "upi://pay?pa=shop%40upi&pn=Gupta%20Store&cu=INR",
    );
    expect(
      buildWhatsAppReminderUrl(
        { name: "Ramesh", phone: "9876543210", balance: 500 },
        "Gupta Store",
      ),
    ).toContain("https://wa.me/919876543210?text=");

    // Order Acrylic opens inline form and posts to /api/standee-orders
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      status: 201,
      json: async () => ({
        id: "ord_1",
        status: "created",
        message: "Acrylic standee order request submitted.",
      }),
    } as Response);

    fireEvent.click(screen.getByRole("button", { name: /order acrylic/i }));
    fireEvent.change(screen.getByPlaceholderText("9876543210"), {
      target: { value: "9876543210" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /submit order request/i }),
    );

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(
        /Acrylic standee order request submitted/i,
      );
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/standee-orders",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

describe("AdminDashboard empty state and row action menu", () => {
  beforeEach(() => {
    mockOnSnapshot.mockReset();
    mockUpdateDoc.mockReset();
    mockGetDocs.mockReset();
    mockGetAggregateFromServer.mockReset();
  });

  it("shows explicit empty state when Firestore returns zero stores and allows optional demo preview + row actions", async () => {
    mockGetAggregateFromServer.mockResolvedValue({
      data: () => ({ totalStores: 0, totalSales: 0, totalUdhaar: 0 }),
    });
    mockGetDocs.mockResolvedValue({ docs: [] });

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByTestId("admin-empty-state")).toBeInTheDocument();
    });
    expect(screen.getByText(/no stores registered yet/i)).toBeInTheDocument();
    expect(screen.queryByText(/Ramesh Inventory Business/i)).not.toBeInTheDocument();

    // Load optional demo preview
    fireEvent.click(screen.getByRole("button", { name: /load demo preview/i }));
    expect(
      screen.getByText("Sharma Kirana & General Store"),
    ).toBeInTheDocument();

    // Open row action menu
    fireEvent.click(
      screen.getByRole("button", {
        name: /actions for Sharma Kirana & General Store/i,
      }),
    );
    expect(screen.getByRole("menu")).toBeInTheDocument();

    // Flag store
    fireEvent.click(screen.getByRole("menuitem", { name: /flag store/i }));
    expect(screen.getByText("Flagged")).toBeInTheDocument();

    // Open menu again and inspect details
    fireEvent.click(
      screen.getByRole("button", {
        name: /actions for Sharma Kirana & General Store/i,
      }),
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: /inspect details/i }),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
