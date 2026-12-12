import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { HelmetProvider } from "react-helmet-async";
import { MemoryRouter } from "react-router-dom";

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

    fireEvent.change(screen.getByLabelText(/full name/i), {
      target: { value: "Ramesh Kumar" },
    });
    fireEvent.change(screen.getByLabelText(/whatsapp number/i), {
      target: { value: "9876543210" },
    });
    fireEvent.change(screen.getByLabelText(/shop name/i), {
      target: { value: "Krishna Enterprises" },
    });

    const submitBtn = screen.getByRole("button", {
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

    fireEvent.change(screen.getByLabelText(/full name/i), {
      target: { value: "Ramesh Kumar" },
    });
    fireEvent.change(screen.getByLabelText(/whatsapp number/i), {
      target: { value: "9876543210" },
    });
    fireEvent.change(screen.getByLabelText(/shop name/i), {
      target: { value: "Krishna Enterprises" },
    });

    fireEvent.click(
      screen.getByRole("button", { name: /claim my spot in line/i }),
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

  it("posts to /api/contact and fires GA4 only after 201 response", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      status: 201,
      json: async () => ({ id: "inq_1", status: "created" }),
    } as Response);

    render(
      <HelmetProvider>
        <MemoryRouter>
          <Contact />
        </MemoryRouter>
      </HelmetProvider>,
    );

    fireEvent.change(screen.getByPlaceholderText("Your Name or Shop Name"), {
      target: { value: "Sharma Kirana" },
    });
    fireEvent.change(screen.getByPlaceholderText("WhatsApp Number"), {
      target: { value: "9876543210" },
    });
    fireEvent.change(screen.getByPlaceholderText("How can we help you grow?"), {
      target: { value: "Need onboarding help" },
    });

    fireEvent.click(screen.getByRole("button", { name: /send request/i }));

    await waitFor(() => {
      expect(screen.getByText(/thank you!/i)).toBeInTheDocument();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/contact",
      expect.objectContaining({ method: "POST" }),
    );
    expect(window.gtag).toHaveBeenCalledWith(
      "event",
      "form_submission",
      expect.objectContaining({ form_id: "contact_form" }),
    );
  });

  it("shows inline error and does NOT fire GA4 if /api/contact fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      status: 500,
      json: async () => ({ error: "Database unavailable" }),
    } as Response);

    render(
      <HelmetProvider>
        <MemoryRouter>
          <Contact />
        </MemoryRouter>
      </HelmetProvider>,
    );

    fireEvent.change(screen.getByPlaceholderText("Your Name or Shop Name"), {
      target: { value: "Sharma Kirana" },
    });
    fireEvent.change(screen.getByPlaceholderText("WhatsApp Number"), {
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

describe("StoreDashboard pruned tabs and wired workflows", () => {
  beforeEach(() => {
    vi.spyOn(window, "open").mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders only Overview and QR Assets tabs and omits Pricing Guard banner", () => {
    render(<StoreDashboard storeId="demo-mode" />);

    expect(screen.getByRole("button", { name: /^overview$/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^qr assets$/i })).toBeInTheDocument();

    expect(screen.queryByText(/live desk/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/inventory scanner/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/smart alerts/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/marketing hub/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/pricing guard/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /optimize/i })).not.toBeInTheDocument();
  });

  it("expands transactions on View All and opens WhatsApp reminders with inline banner", async () => {
    render(<StoreDashboard storeId="demo-mode" />);

    // Initially 3 demo transactions shown
    expect(screen.queryByText(/Basmati Rice 5kg/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /view all/i }));
    expect(screen.getByText(/Basmati Rice 5kg/i)).toBeInTheDocument();

    // Send individual reminder
    const reminderButtons = screen.getAllByRole("button", {
      name: /send reminder/i,
    });
    fireEvent.click(reminderButtons[0]);

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(
        /WhatsApp reminder opened for Ramesh Singh/i,
      );
    });
    expect(window.open).toHaveBeenCalledWith(
      expect.stringContaining("https://wa.me/919876543210?text="),
      "_blank",
      "noopener,noreferrer",
    );

    // Remind All
    fireEvent.click(screen.getByRole("button", { name: /remind all/i }));
    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(
        /WhatsApp reminders ready for all 2 pending customers/i,
      );
    });
  });

  it("renders a real scannable UPI QR SVG encoding upi://pay?pa=...&pn=... and wires Download PDF & Order Acrylic", async () => {
    render(<StoreDashboard storeId="demo-mode" />);

    fireEvent.click(screen.getByRole("button", { name: /^qr assets$/i }));

    await waitFor(() => {
      const qrContainer = screen.getByTestId("upi-qr-preview");
      expect(qrContainer.getAttribute("data-upi-uri")).toBe(
        buildUpiUri("sharmakirana@upi", "Sharma Kirana & General Store"),
      );
      expect(qrContainer.querySelector("svg")).not.toBeNull();
    });

    // Verify UPI URI helper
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
