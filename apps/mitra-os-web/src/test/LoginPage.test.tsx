import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";

const mockSignInWithEmailAndPassword = vi.fn();
const mockSendEmailVerification = vi.fn();
let authStateCallback: ((user: unknown) => void | Promise<void>) | null = null;
const mockAddDoc = vi.fn();
const mockSetDoc = vi.fn();
const mockGetDoc = vi.fn();

vi.mock("firebase/auth", () => ({
  getAuth: vi.fn(() => ({ currentUser: null })),
  onAuthStateChanged: vi.fn((_auth, cb: (user: unknown) => void) => {
    authStateCallback = cb;
    cb(null);
    return vi.fn();
  }),
  signOut: vi.fn().mockResolvedValue(undefined),
  GoogleAuthProvider: vi.fn(),
  signInWithPopup: vi.fn(),
  signInWithEmailAndPassword: (...args: unknown[]) =>
    mockSignInWithEmailAndPassword(...args),
  sendEmailVerification: (...args: unknown[]) =>
    mockSendEmailVerification(...args),
}));

vi.mock("firebase/firestore", () => ({
  getFirestore: vi.fn(() => ({})),
  doc: vi.fn((_db, ...segments: string[]) => ({ path: segments.join("/") })),
  getDoc: (...args: unknown[]) => mockGetDoc(...args),
  setDoc: (...args: unknown[]) => mockSetDoc(...args),
  collection: vi.fn((_db, ...segments: string[]) => ({ path: segments.join("/") })),
  addDoc: (...args: unknown[]) => mockAddDoc(...args),
  serverTimestamp: vi.fn(() => "SERVER_TIMESTAMP"),
}));

import { LoginPage } from "../../components/LoginPage";
import { AuthSessionProvider } from "../../contexts/AuthSessionContext";

function renderLoginPage() {
  return render(
    <HelmetProvider>
      <AuthSessionProvider>
        <MemoryRouter initialEntries={["/login"]}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route
              path="/dashboard"
              element={<div data-testid="dashboard-page">Dashboard</div>}
            />
          </Routes>
        </MemoryRouter>
      </AuthSessionProvider>
    </HelmetProvider>
  );
}

describe("LoginPage email verification flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    authStateCallback = null;
    mockGetDoc.mockResolvedValue({ exists: () => false, data: () => ({}) });
    mockAddDoc.mockResolvedValue({ id: "store-123" });
    mockSetDoc.mockResolvedValue(undefined);
  });

  it("prompts unverified users on login and lets them resend the verification email", async () => {
    const mockUser = {
      uid: "unverified-1",
      email: "merchant@example.com",
      emailVerified: false,
    };
    mockSignInWithEmailAndPassword.mockResolvedValue({ user: mockUser });
    mockSendEmailVerification.mockResolvedValue(undefined);

    renderLoginPage();

    fireEvent.change(screen.getByLabelText(/Email Address/i), {
      target: { value: "merchant@example.com" },
    });
    fireEvent.change(screen.getByLabelText(/Password/i), {
      target: { value: "securePass123" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Sign In to Store/i }));

    expect(
      await screen.findByText(
        /Please verify your email address before creating a store/i
      )
    ).toBeInTheDocument();
    expect(screen.queryByTestId("dashboard-page")).not.toBeInTheDocument();

    const resendBtn = screen.getByRole("button", {
      name: /Resend Verification Email/i,
    });
    fireEvent.click(resendBtn);

    await waitFor(() => {
      expect(mockSendEmailVerification).toHaveBeenCalledWith(mockUser);
    });
    expect(
      await screen.findByText(/Verification email sent!/i)
    ).toBeInTheDocument();
  });

  it("navigates to /dashboard when a verified user with active RBAC claims logs in", async () => {
    const mockUser = {
      uid: "verified-1",
      email: "verified@example.com",
      emailVerified: true,
      getIdTokenResult: vi.fn().mockResolvedValue({
        claims: {
          role: "client",
          shop_id: "store-123",
          status: "active",
          email_verified: true,
        },
      }),
    };
    mockSignInWithEmailAndPassword.mockResolvedValue({ user: mockUser });

    renderLoginPage();

    fireEvent.change(screen.getByLabelText(/Email Address/i), {
      target: { value: "verified@example.com" },
    });
    fireEvent.change(screen.getByLabelText(/Password/i), {
      target: { value: "securePass123" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Sign In to Store/i }));

    expect(await screen.findByTestId("dashboard-page")).toBeInTheDocument();
  });

  it("never performs client-side default store auto-provisioning in AuthSessionProvider", async () => {
    renderLoginPage();

    expect(authStateCallback).toBeTypeOf("function");

    await act(async () => {
      await authStateCallback!({
        uid: "unverified-user",
        displayName: "Unverified Merchant",
        emailVerified: false,
        getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} }),
      });
    });
    expect(mockAddDoc).not.toHaveBeenCalled();
    expect(mockSetDoc).not.toHaveBeenCalled();

    await act(async () => {
      await authStateCallback!({
        uid: "verified-user",
        displayName: "Verified Merchant",
        emailVerified: true,
        getIdTokenResult: vi.fn().mockResolvedValue({
          claims: {
            role: "client",
            shop_id: "store-123",
            status: "active",
            email_verified: true,
          },
        }),
      });
    });
    expect(mockAddDoc).not.toHaveBeenCalled();
    expect(mockSetDoc).not.toHaveBeenCalled();
  });
});
