import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";

vi.mock("firebase/auth", () => ({
  getAuth: vi.fn(() => ({})),
  onAuthStateChanged: vi.fn((_auth, cb: (user: unknown) => void) => {
    cb(null);
    return vi.fn();
  }),
  signOut: vi.fn().mockResolvedValue(undefined),
  GoogleAuthProvider: vi.fn(),
  signInWithPopup: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
}));

vi.mock("firebase/firestore", () => ({
  getFirestore: vi.fn(() => ({})),
  doc: vi.fn(),
  getDoc: vi.fn().mockResolvedValue({ exists: () => false, data: () => ({}) }),
  setDoc: vi.fn(),
  collection: vi.fn(),
  addDoc: vi.fn(),
  serverTimestamp: vi.fn(),
}));

import { AuthSessionProvider } from "../../contexts/AuthSessionContext";
import Layout from "../Layout";
import { Button } from "../ui/Button";
import { StatWidget } from "../ui/StatWidget";
import Pricing from "../Pricing";
import Features from "../Features";

describe("Accessibility shell, focus indicators, and heading hierarchy", () => {
  it("renders a skip link targeting #main-content and semantic landmarks in the public shell", () => {
    const { container } = render(
      <AuthSessionProvider>
        <MemoryRouter initialEntries={["/features"]}>
          <Layout>
            <h1>Features Heading</h1>
          </Layout>
        </MemoryRouter>
      </AuthSessionProvider>,
    );

    const skipLink = screen.getByRole("link", { name: /skip to main content/i });
    expect(skipLink.getAttribute("href")).toBe("#main-content");

    const main = container.querySelector("main#main-content");
    expect(main).not.toBeNull();
    expect(main?.getAttribute("tabindex")).toBe("-1");

    const header = container.querySelector("header");
    expect(header).not.toBeNull();
    expect(header?.querySelector('nav[aria-label="Primary"]')).not.toBeNull();

    const migrationNotice = container.querySelector("#ai-migration-notice");
    expect(migrationNotice?.getAttribute("aria-hidden")).toBe("true");

    const activeLink = screen.getByRole("link", { name: "Features" });
    expect(activeLink.getAttribute("aria-current")).toBe("page");

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens and closes the public mobile drawer as an accessible modal dialog with nav landmark", async () => {
    render(
      <AuthSessionProvider>
        <MemoryRouter initialEntries={["/pricing"]}>
          <Layout>
            <h1>Pricing</h1>
          </Layout>
        </MemoryRouter>
      </AuthSessionProvider>,
    );

    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /open navigation menu/i }));

    const dialog = await screen.findByRole("dialog", { name: /main navigation/i });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const mobileNav = dialog.querySelector('nav[aria-label="Mobile navigation"]');
    expect(mobileNav).not.toBeNull();
    expect(
      mobileNav?.querySelector('a[href="/pricing"]')?.getAttribute("aria-current"),
    ).toBe("page");

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders skip link, labeled primary nav, aria-current, and #main-content in the authenticated shell", () => {
    const { container } = render(
      <AuthSessionProvider>
        <MemoryRouter initialEntries={["/dashboard"]}>
          <Layout>
            <h1>Store Dashboard</h1>
          </Layout>
        </MemoryRouter>
      </AuthSessionProvider>,
    );

    const skipLink = screen.getByRole("link", { name: /skip to main content/i });
    expect(skipLink.getAttribute("href")).toBe("#main-content");
    expect(container.querySelector("main#main-content")?.getAttribute("tabindex")).toBe("-1");

    const primaryNav = container.querySelector('nav[aria-label="Primary"]');
    expect(primaryNav).not.toBeNull();
    expect(
      primaryNav?.querySelector('a[href="/dashboard"]')?.getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("includes explicit focus-visible classes on Button", () => {
    render(<Button>Action</Button>);
    const btn = screen.getByRole("button", { name: "Action" });
    expect(btn.className).toContain("focus-visible:outline-2");
    expect(btn.className).toContain("focus-visible:ring-2");
  });

  it("renders StatWidget metric value as paragraph instead of h3", () => {
    const { container } = render(
      <StatWidget label="Total Sales" value="₹45,200" icon={<span>₹</span>} />,
    );
    expect(container.querySelector("h3")).toBeNull();
    expect(screen.getByText("₹45,200").tagName).toBe("P");
  });

  it("renders sequential h1 -> h2 headings on Pricing and Features", () => {
    const { container: pricingContainer } = render(
      <HelmetProvider>
        <MemoryRouter>
          <Pricing />
        </MemoryRouter>
      </HelmetProvider>,
    );
    expect(pricingContainer.querySelectorAll("h1").length).toBe(1);
    expect(pricingContainer.querySelectorAll("h2").length).toBeGreaterThan(0);
    expect(pricingContainer.querySelectorAll("h3").length).toBe(0);

    const { container: featuresContainer } = render(
      <HelmetProvider>
        <MemoryRouter>
          <Features />
        </MemoryRouter>
      </HelmetProvider>,
    );
    expect(featuresContainer.querySelectorAll("h1").length).toBe(1);
    expect(featuresContainer.querySelectorAll("h2").length).toBeGreaterThan(0);
    expect(featuresContainer.querySelectorAll("h3").length).toBe(0);
  });
});
