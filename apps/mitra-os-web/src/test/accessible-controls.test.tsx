import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";

vi.mock("../../firebase", () => ({
  auth: {},
  db: {},
}));

vi.mock("firebase/auth", () => ({
  signOut: vi.fn(),
  signInWithPopup: vi.fn(),
  GoogleAuthProvider: vi.fn(),
  signInWithRedirect: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  createUserWithEmailAndPassword: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
  updateProfile: vi.fn(),
}));

vi.mock("firebase/firestore", () => ({
  collection: vi.fn(() => ({})),
  query: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  orderBy: vi.fn(() => ({})),
  startAfter: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  doc: vi.fn(() => ({})),
  count: vi.fn(() => ({})),
  sum: vi.fn(() => ({})),
  getDocs: vi.fn().mockResolvedValue({ docs: [] }),
  getAggregateFromServer: vi.fn().mockResolvedValue({
    data: () => ({ totalStores: 0, totalSales: 0, totalUdhaar: 0 }),
  }),
  onSnapshot: vi.fn((_ref: unknown, cb: (snap: unknown) => void) => {
    cb({
      docs: [],
      exists: () => false,
      data: () => ({}),
    });
    return () => {};
  }),
}));

vi.mock("../../services/geminiService", () => ({
  generateV2Response: vi.fn().mockResolvedValue("Mock reply"),
  routeMessage: vi.fn().mockResolvedValue({ intent: "general", confidence: 0.9 }),
  generateAlertAction: vi.fn().mockResolvedValue("Mock nudge message"),
  generateMarketingContent: vi.fn().mockResolvedValue("Mock marketing"),
  generateMarketingPoster: vi.fn().mockResolvedValue(null),
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  BarChart: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Bar: () => <div />,
  XAxis: () => <div />,
  YAxis: () => <div />,
  CartesianGrid: () => <div />,
  Tooltip: () => <div />,
  Cell: () => <div />,
}));

vi.mock("../../contexts/AuthSessionContext", () => ({
  useAuthSession: () => ({
    user: null,
    demoSession: null,
    role: null,
    loading: false,
    isAuthenticated: false,
    isAdmin: false,
    isDemo: false,
    startDemoSession: vi.fn(),
    syncDemoSession: vi.fn(),
    logout: vi.fn().mockResolvedValue(undefined),
  }),
}));

import { Button } from "../../components/ui/Button";
import { SocialIconLink } from "../../components/ui/SocialIconLink";
import Layout from "../../components/Layout";
import { WhatsAppSimulation } from "../../components/WhatsAppSimulation";
import { AiEngineeringEcosystem } from "../../components/AiEngineeringEcosystem";
import { AdminDashboard } from "../../components/AdminDashboard";
import { StoreDashboard } from "../../components/StoreDashboard";
import { AlertsModule } from "../../components/dashboard/AlertsModule";

// Compile-time type assertions verified by `tsc --noEmit`
function _typeLevelChecks() {
  // @ts-expect-error icon button requires aria-label or aria-labelledby
  const _missingIconLabel = <Button size="icon">X</Button>;

  // @ts-expect-error SocialIconLink requires label prop
  const _missingSocialLabel = <SocialIconLink href="https://example.com" icon={<svg />} />;

  void _missingIconLabel;
  void _missingSocialLabel;
}
void _typeLevelChecks;

describe("Accessible Button and SocialIconLink primitives", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("defaults Button type to button and hides decorative icons and loader", () => {
    const { rerender } = render(
      <Button leftIcon={<span>L</span>} rightIcon={<span>R</span>}>
        Save
      </Button>,
    );

    const button = screen.getByRole("button", { name: "Save" });
    expect(button).toHaveAttribute("type", "button");
    const hiddenSpans = button.querySelectorAll('[aria-hidden="true"]');
    expect(hiddenSpans.length).toBe(2);

    rerender(
      <Button type="submit" isLoading aria-label="Submitting form">
        Save
      </Button>,
    );
    const loadingBtn = screen.getByRole("button", { name: "Submitting form" });
    expect(loadingBtn).toHaveAttribute("type", "submit");
    expect(loadingBtn.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
  });

  it("supports size='icon' with aria-label and aria-labelledby", () => {
    render(
      <div>
        <span id="custom-btn-label">Refresh feed</span>
        <Button size="icon" aria-label="Close panel">
          <span aria-hidden="true">✕</span>
        </Button>
        <Button size="icon" aria-labelledby="custom-btn-label">
          <span aria-hidden="true">↻</span>
        </Button>
      </div>,
    );

    expect(screen.getByRole("button", { name: "Close panel" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh feed" })).toBeInTheDocument();
  });

  it("renders SocialIconLink with sr-only text, aria-hidden SVG, and safe external attrs", () => {
    render(
      <SocialIconLink
        href="https://www.linkedin.com/company/dukaanmitra/"
        label="DukaanMitra on LinkedIn"
        icon={
          <svg viewBox="0 0 24 24">
            <path d="M0 0h24v24H0z" />
          </svg>
        }
      />,
    );

    const link = screen.getByRole("link", { name: "DukaanMitra on LinkedIn" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link.querySelector("span.sr-only")).toHaveTextContent(
      "DukaanMitra on LinkedIn",
    );
    expect(link.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
  });

  it("rejects empty SocialIconLink labels at runtime", () => {
    expect(() =>
      render(
        <SocialIconLink
          href="https://example.com"
          label="   "
          icon={<svg viewBox="0 0 24 24" />}
        />,
      ),
    ).toThrow(/non-empty label/i);
  });
});

describe("Migrated icon controls across Mitra OS Web", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("exposes accessible names for Layout public mobile menu and footer social links", () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Layout>
          <div>Content</div>
        </Layout>
      </MemoryRouter>,
    );

    const openMenuBtn = screen.getByRole("button", {
      name: "Open navigation menu",
    });
    expect(openMenuBtn).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(openMenuBtn);
    expect(openMenuBtn).toHaveAttribute("aria-expanded", "true");

    const closeMenuBtn = screen.getByRole("button", {
      name: "Close navigation menu",
    });
    fireEvent.click(closeMenuBtn);
    expect(openMenuBtn).toHaveAttribute("aria-expanded", "false");

    expect(
      screen.getByRole("link", { name: "DukaanMitra on LinkedIn" }),
    ).toHaveAttribute("href", "https://www.linkedin.com/company/dukaanmitra/");
    expect(
      screen.getByRole("link", { name: "DukaanMitra on YouTube" }),
    ).toHaveAttribute(
      "href",
      "https://youtube.com/@officialdukaanmitra?si=pqTRln23pvA-9Fdi",
    );
  });

  it("exposes accessible names for Layout authenticated mobile menu and drawer close", () => {
    render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <Layout user={{ displayName: "Demo Merchant" } as never}>
          <div>Dashboard</div>
        </Layout>
      </MemoryRouter>,
    );

    const toggleMenuBtn = screen.getByRole("button", {
      name: "Open navigation menu",
    });
    expect(toggleMenuBtn).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(toggleMenuBtn);
    expect(toggleMenuBtn).toHaveAttribute("aria-expanded", "true");

    const closeButtons = screen.getAllByRole("button", {
      name: "Close navigation menu",
    });
    expect(closeButtons.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(closeButtons[closeButtons.length - 1]);
    expect(toggleMenuBtn).toHaveAttribute("aria-expanded", "false");
  });

  it("exposes accessible name for WhatsAppSimulation send button", () => {
    render(<WhatsAppSimulation />);

    const sendBtn = screen.getByRole("button", { name: "Send message" });
    expect(sendBtn).toBeDisabled();
    expect(sendBtn).toHaveAttribute("type", "button");
  });

  it("exposes accessible names for AiEngineeringEcosystem copy and QR close buttons", () => {
    render(
      <HelmetProvider>
        <MemoryRouter>
          <AiEngineeringEcosystem />
        </MemoryRouter>
      </HelmetProvider>,
    );

    expect(
      screen.getByRole("button", { name: "Copy MCP configuration" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Copy OpenAPI URL" }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /Scan QR to Link Phone/i }),
    );
    const closeQrBtn = screen.getByRole("button", {
      name: "Close WhatsApp QR code dialog",
    });
    expect(closeQrBtn).toBeInTheDocument();
    fireEvent.click(closeQrBtn);
    expect(
      screen.queryByRole("button", { name: "Close WhatsApp QR code dialog" }),
    ).not.toBeInTheDocument();
  });

  it("exposes accessible names for AdminDashboard interactive controls", async () => {
    render(<AdminDashboard />);

    expect(
      await screen.findByRole("button", { name: "Refresh Metrics" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("tablist", { name: "Filter platform shops" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: "All Shops" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: "Delivery Ops" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Search shops or WhatsApp" }),
    ).toBeInTheDocument();
  });

  it("exposes accessible name for StoreDashboard alert modal close button", () => {
    render(
      <MemoryRouter initialEntries={["/dashboard/alerts"]}>
        <Routes>
          <Route path="/dashboard" element={<StoreDashboard storeId="demo-mode" />}>
            <Route path="alerts" element={<AlertsModule />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    const triggerButtons = screen.getAllByRole("button", {
      name: /RESOLVE & SEND/i,
    });
    fireEvent.click(triggerButtons[0]);

    const closeAlertBtn = screen.getByRole("button", {
      name: "Close alert dialog",
    });
    expect(closeAlertBtn).toBeInTheDocument();
    fireEvent.click(closeAlertBtn);
    expect(
      screen.queryByRole("button", { name: "Close alert dialog" }),
    ).not.toBeInTheDocument();
  });
});
