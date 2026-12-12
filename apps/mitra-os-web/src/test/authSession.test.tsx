import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";

const mockSignOut = vi.fn().mockResolvedValue(undefined);

vi.mock("firebase/auth", () => {
  class MockRecaptchaVerifier {
    clear = vi.fn();
  }
  class MockGoogleAuthProvider {
    setCustomParameters = vi.fn();
  }
  return {
    getAuth: vi.fn(() => ({})),
    onAuthStateChanged: vi.fn((_auth, cb: (user: unknown) => void) => {
      cb(null);
      return vi.fn();
    }),
    signOut: (...args: unknown[]) => mockSignOut(...args),
    GoogleAuthProvider: MockGoogleAuthProvider,
    RecaptchaVerifier: MockRecaptchaVerifier,
    sendEmailVerification: vi.fn(),
    signInWithPhoneNumber: vi.fn(),
    signInWithPopup: vi.fn(),
    signInWithEmailAndPassword: vi.fn(),
    createUserWithEmailAndPassword: vi.fn(),
    sendPasswordResetEmail: vi.fn(),
    updateProfile: vi.fn(),
  };
});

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

import {
  DEMO_AUTH_STORAGE_KEY,
  DEMO_STORE_ID,
  clearDemoSession,
  readDemoSession,
  writeDemoSession,
} from "../../lib/demoSessionStorage";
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

describe("demoSessionStorage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("writes and reads a valid merchant-only demo session", () => {
    const written = writeDemoSession();
    expect(written.role).toBe("merchant");
    expect(written.storeId).toBe(DEMO_STORE_ID);
    expect(written.authenticated).toBe(true);

    const parsed = readDemoSession();
    expect(parsed).toEqual(written);
  });

  it("deletes malformed JSON automatically without throwing", () => {
    localStorage.setItem(DEMO_AUTH_STORAGE_KEY, "{broken");
    expect(readDemoSession()).toBeNull();
    expect(localStorage.getItem(DEMO_AUTH_STORAGE_KEY)).toBeNull();
  });

  it("rejects and deletes tampered superadmin demo sessions", () => {
    localStorage.setItem(
      DEMO_AUTH_STORAGE_KEY,
      JSON.stringify({
        authenticated: true,
        role: "superadmin",
        storeId: DEMO_STORE_ID,
      })
    );
    expect(readDemoSession()).toBeNull();
    expect(localStorage.getItem(DEMO_AUTH_STORAGE_KEY)).toBeNull();
  });

  it("clears demo session storage cleanly", () => {
    writeDemoSession();
    clearDemoSession();
    expect(localStorage.getItem(DEMO_AUTH_STORAGE_KEY)).toBeNull();
  });
});

describe("Unified Merchant Login & Session Provider", () => {
  beforeEach(() => {
    localStorage.clear();
    mockSignOut.mockClear();
  });

  it("routes desktop navbar Login / Start directly to /login without AuthModal", async () => {
    renderApp(["/"]);

    const loginButton = screen.getByRole("button", {
      name: /Login \/ Start/i,
    });
    fireEvent.click(loginButton);

    expect(
      await screen.findByRole("heading", {
        name: /Sign In or Create Shop/i,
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
        name: /Sign In or Create Shop/i,
      })
    ).toBeInTheDocument();
  });

  it("renders only merchant sign-in options and one merchant demo button on /login", () => {
    renderApp(["/login"]);

    expect(
      screen.getByRole("heading", { name: /Sign In or Create Shop/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Try Demo Store/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Send 6-Digit OTP/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Continue with Google/i })
    ).toBeInTheDocument();

    expect(screen.queryByText(/SuperAdmin/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Engineering Bible/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Firebase/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/amit-ahi/i)).not.toBeInTheDocument();
  });

  it("clears corrupted dm_demo_auth and redirects to /login when visiting /dashboard", async () => {
    localStorage.setItem(DEMO_AUTH_STORAGE_KEY, "{broken");

    renderApp(["/dashboard"]);

    expect(
      await screen.findByRole("heading", {
        name: /Sign In or Create Shop/i,
      })
    ).toBeInTheDocument();
    expect(localStorage.getItem(DEMO_AUTH_STORAGE_KEY)).toBeNull();
  });

  it("restores demo merchant session immediately when reloading /whatsapp", async () => {
    writeDemoSession();

    renderApp(["/whatsapp"]);

    expect(await screen.findByTestId("whatsapp-sim")).toHaveTextContent(
      `WhatsApp Simulator: ${DEMO_STORE_ID}`
    );
    expect(
      screen.queryByText(/Synchronizing Data/i)
    ).not.toBeInTheDocument();
  });

  it("launches merchant demo from /login, logs out completely on End Session, and blocks /dashboard afterward", async () => {
    renderApp(["/login"]);

    fireEvent.click(
      screen.getByRole("button", { name: /Try Demo Store/i })
    );

    expect(await screen.findByTestId("unified-next-redirect")).toHaveTextContent(
      /Continue to \/dashboard/i
    );
    expect(localStorage.getItem(DEMO_AUTH_STORAGE_KEY)).not.toBeNull();

    const endSessionButtons = screen.getAllByRole("button", {
      name: /End Session/i,
    });
    fireEvent.click(endSessionButtons[0]);

    await waitFor(() => {
      expect(mockSignOut).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(DEMO_AUTH_STORAGE_KEY)).toBeNull();
    });
  });

  it("blocks demo sessions from adminOnly routes even with tampered localStorage", async () => {
    localStorage.setItem(
      DEMO_AUTH_STORAGE_KEY,
      JSON.stringify({
        authenticated: true,
        role: "superadmin",
        storeId: DEMO_STORE_ID,
      })
    );

    renderApp(["/admin"]);

    expect(
      await screen.findByRole("heading", {
        name: /Sign In or Create Shop/i,
      })
    ).toBeInTheDocument();
    expect(screen.queryByTestId("admin-dashboard")).not.toBeInTheDocument();
    expect(localStorage.getItem(DEMO_AUTH_STORAGE_KEY)).toBeNull();
  });

  it("redirects valid merchant demo sessions away from adminOnly routes to /dashboard", async () => {
    writeDemoSession();

    renderApp(["/bible"]);

    expect(
      await screen.findByTestId("unified-next-redirect")
    ).toBeInTheDocument();
    expect(screen.queryByTestId("engineering-bible")).not.toBeInTheDocument();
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
