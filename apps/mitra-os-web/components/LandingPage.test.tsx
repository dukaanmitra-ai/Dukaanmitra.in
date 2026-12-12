import React from "react";
import { describe, it, expect, vi } from "vitest";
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

import { AuthSessionProvider } from "../contexts/AuthSessionContext";
import LandingPage from "./LandingPage";
import Layout from "./Layout";

function renderLandingPage() {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={["/"]}>
        <AuthSessionProvider>
          <Layout>
            <LandingPage />
          </Layout>
        </AuthSessionProvider>
      </MemoryRouter>
    </HelmetProvider>,
  );
}

describe("LandingPage & Layout streamlining", () => {
  it("renders Start Free and Open Demo in the hero without System Core Online pill", () => {
    renderLandingPage();

    expect(
      screen.getByRole("button", { name: "Start Free" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Open Demo" }),
    ).toBeTruthy();
    expect(screen.queryByText(/System Core Online/i)).toBeNull();
    expect(screen.queryByText(/Claim Exclusive Spot/i)).toBeNull();
  });

  it("renders 5 focused sections and omits SEO walls and Android Studio APK manual", () => {
    const { container } = renderLandingPage();

    const sections = container.querySelectorAll("main section");
    expect(sections.length).toBe(5);
    expect(screen.queryByText(/Android Studio/i)).toBeNull();
    expect(screen.queryByText(/Top Growth Guides/i)).toBeNull();
    expect(screen.queryByText(/Areas We Serve/i)).toBeNull();
    expect(screen.queryByText(/Why Spatial Web/i)).toBeNull();
  });

  it("defers loading YouTube iframe until play button is clicked", () => {
    const { container } = renderLandingPage();

    expect(container.querySelector("iframe")).toBeNull();

    const playButton = screen.getByRole("button", {
      name: /Play DukaanMitra AI product demo video/i,
    });
    fireEvent.click(playButton);

    const iframe = container.querySelector("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("src")).toContain(
      "https://www.youtube.com/embed/AgjXUeejXDk",
    );
  });

  it("renders 3 pricing cards in a 3-column desktop grid", () => {
    const { container } = renderLandingPage();

    const pricingSection = container.querySelector("#pricing");
    expect(pricingSection).not.toBeNull();
    const grid = pricingSection?.querySelector(".lg\\:grid-cols-3");
    expect(grid).not.toBeNull();
    expect(pricingSection?.querySelector(".lg\\:grid-cols-4")).toBeNull();
    expect(screen.getByText("Khata Basic")).toBeTruthy();
    expect(screen.getByText("Merchant Pro")).toBeTruthy();
    expect(screen.getByText("Growth + Supply")).toBeTruthy();
  });

  it("renders 6 collapsed FAQ accordion items and links to /faq", () => {
    const { container } = renderLandingPage();

    const faqSection = container.querySelector("#faq");
    expect(faqSection).not.toBeNull();

    const triggers = faqSection?.querySelectorAll("button[aria-expanded]");
    expect(triggers?.length).toBe(6);

    triggers?.forEach((btn) => {
      expect(btn.getAttribute("aria-expanded")).toBe("false");
    });

    // Click first FAQ item to expand
    fireEvent.click(triggers![0]);
    expect(triggers![0].getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getByText(/AI-powered WhatsApp Business Operating System/i),
    ).toBeTruthy();

    // Link to /faq exists
    const faqLinks = Array.from(faqSection!.querySelectorAll("a")).filter(
      (a) => a.getAttribute("href") === "/faq",
    );
    expect(faqLinks.length).toBeGreaterThan(0);
  });

  it("exposes footer links to /coverage, /keywords, and /android-app", () => {
    const { container } = renderLandingPage();

    const footer = container.querySelector("footer");
    expect(footer).not.toBeNull();
    expect(footer?.querySelector('a[href="/coverage"]')).not.toBeNull();
    expect(footer?.querySelector('a[href="/keywords"]')).not.toBeNull();
    expect(footer?.querySelector('a[href="/android-app"]')).not.toBeNull();
  });
});
