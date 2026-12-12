import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";

const mockSignOut = vi.fn().mockResolvedValue(undefined);
let mockFirebaseUser: {
  uid: string;
  displayName?: string;
  email?: string;
  getIdTokenResult: () => Promise<{ claims: Record<string, unknown> }>;
} | null = null;

vi.mock("firebase/auth", () => ({
  getAuth: vi.fn(() => ({})),
  onAuthStateChanged: vi.fn((_auth, cb: (user: unknown) => void) => {
    cb(mockFirebaseUser);
    return vi.fn();
  }),
  signOut: (...args: unknown[]) => mockSignOut(...args),
  GoogleAuthProvider: vi.fn(),
  sendEmailVerification: vi.fn(),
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
  query: vi.fn(),
  where: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(() => vi.fn()),
}));

vi.mock("../../components/StoreDashboard", () => ({
  StoreDashboard: ({ storeId }: { storeId: string }) => (
    <div data-testid="store-dashboard">Store Dashboard: {storeId}</div>
  ),
}));

vi.mock("../../components/WhatsAppSimulation", () => ({
  WhatsAppSimulation: ({ storeId }: { storeId: string }) => (
    <div data-testid="whatsapp-sim">WhatsApp Simulator: {storeId}</div>
  ),
}));

vi.mock("../../components/AdminDashboard", () => ({
  AdminDashboard: () => <div data-testid="admin-dashboard">Admin Dashboard</div>,
}));

vi.mock("../../components/SeoDashboard", () => ({
  default: () => <div data-testid="seo-dashboard">SEO Dashboard</div>,
}));

vi.mock("../../components/DukaanMitraEngineeringBible", () => ({
  DukaanMitraEngineeringBible: () => (
    <div data-testid="engineering-bible">Engineering Bible</div>
  ),
}));

import { AppErrorBoundary } from "../../components/AppErrorBoundary";
import App from "../../App";

function renderApp(initialEntries: string[] = ["/"]) {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={initialEntries}>
        <App />
      </MemoryRouter>
    </HelmetProvider>
  );
}

describe("Unified Merchant Login & 5-Tier RBAC Session Provider", () => {
  beforeEach(() => {
    localStorage.clear();
    mockSignOut.mockClear();
    mockFirebaseUser = null;
  });

  it("routes desktop navbar Login / Start directly to /login without AuthModal", async () => {
    renderApp(["/"]);

    const loginButton = screen.getByRole("button", {
      name: /Login \/ Start/i,
    });
    fireEvent.click(loginButton);

    expect(
      await screen.findByRole("heading", {
        name: /DukaanMitra Merchant Portal/i,
      })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Terminal authentication/i)
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Debug Google Login/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/amit-ahi/i)).not.toBeInTheDocument();
  });

  it("routes mobile drawer Login / Start Now directly to /login", async () => {
    renderApp(["/"]);

    fireEvent.click(
      screen.getByRole("button", {
        name: /Open navigation menu/i,
      })
    );

    const mobileLoginBtn = await screen.findByRole("button", {
      name: /Login \/ Start Now/i,
    });
    fireEvent.click(mobileLoginBtn);

    expect(
      await screen.findByRole("heading", {
        name: /DukaanMitra Merchant Portal/i,
      })
    ).toBeInTheDocument();
  });

  it("renders verified merchant sign-in options without localStorage demo bypass on /login", () => {
    renderApp(["/login"]);

    expect(
      screen.getByRole("heading", { name: /DukaanMitra Merchant Portal/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Sign In to Store/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Continue with Google/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Launch Demo Merchant Dashboard/i })
    ).not.toBeInTheDocument();
  });

  it("redirects unauthenticated users away from /dashboard to /login", async () => {
    renderApp(["/dashboard"]);

    expect(
      await screen.findByRole("heading", {
        name: /DukaanMitra Merchant Portal/i,
      })
    ).toBeInTheDocument();
  });

  it("grants dashboard access to an active Firebase user with verified client claims and logs out cleanly", async () => {
    mockFirebaseUser = {
      uid: "usr_client_1",
      displayName: "Sharma Ji",
      email: "sharma@dukaanmitra.in",
      getIdTokenResult: vi.fn().mockResolvedValue({
        claims: {
          role: "client",
          shop_id: "shop-sharma-01",
          status: "active",
          email_verified: true,
        },
      }),
    };

    renderApp(["/dashboard"]);

    expect(await screen.findByTestId("store-dashboard")).toHaveTextContent(
      "Store Dashboard: shop-sharma-01"
    );

    const endSessionButtons = screen.getAllByRole("button", {
      name: /End Session/i,
    });
    fireEvent.click(endSessionButtons[0]);

    await waitFor(() => {
      expect(mockSignOut).toHaveBeenCalledTimes(1);
    });
  });

  it("blocks suspended users from protected routes even with a Firebase user", async () => {
    mockFirebaseUser = {
      uid: "usr_suspended_1",
      email: "suspended@dukaanmitra.in",
      getIdTokenResult: vi.fn().mockResolvedValue({
        claims: {
          role: "client",
          shop_id: "shop-sharma-01",
          status: "suspended",
          email_verified: true,
        },
      }),
    };

    renderApp(["/dashboard"]);

    expect(
      await screen.findByRole("heading", {
        name: /DukaanMitra Merchant Portal/i,
      })
    ).toBeInTheDocument();
    expect(screen.queryByTestId("store-dashboard")).not.toBeInTheDocument();
  });

  it("blocks non-super_admin users from adminOnly routes and redirects to /dashboard", async () => {
    mockFirebaseUser = {
      uid: "usr_client_2",
      email: "merchant@dukaanmitra.in",
      getIdTokenResult: vi.fn().mockResolvedValue({
        claims: {
          role: "client",
          shop_id: "shop-sharma-02",
          status: "active",
          email_verified: true,
        },
      }),
    };

    renderApp(["/admin"]);

    expect(await screen.findByTestId("store-dashboard")).toHaveTextContent(
      "Store Dashboard: shop-sharma-02"
    );
    expect(screen.queryByTestId("admin-dashboard")).not.toBeInTheDocument();
  });

  it("allows active super_admin users onto adminOnly routes", async () => {
    mockFirebaseUser = {
      uid: "usr_admin_1",
      email: "admin@dukaanmitra.in",
      getIdTokenResult: vi.fn().mockResolvedValue({
        claims: {
          role: "super_admin",
          shop_id: "shop-hq",
          status: "active",
          email_verified: true,
        },
      }),
    };

    renderApp(["/admin"]);

    expect(await screen.findByTestId("admin-dashboard")).toBeInTheDocument();
  });
});

describe("AppErrorBoundary", () => {
  it("renders a merchant-friendly fallback card with reload action when a route throws", () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const onReload = vi.fn();

    const BrokenRoute = () => {
      throw new Error("Simulated route crash");
    };

    render(
      <AppErrorBoundary onReload={onReload}>
        <MemoryRouter initialEntries={["/crash"]}>
          <Routes>
            <Route path="/crash" element={<BrokenRoute />} />
          </Routes>
        </MemoryRouter>
      </AppErrorBoundary>
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText(/Something went wrong/i)).toBeInTheDocument();

    const reloadBtn = screen.getByRole("button", { name: /Reload Page/i });
    fireEvent.click(reloadBtn);
    expect(onReload).toHaveBeenCalledTimes(1);

    consoleSpy.mockRestore();
  });
});
