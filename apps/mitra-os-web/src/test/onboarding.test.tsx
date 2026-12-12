import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";

// Mock firebase/auth
const mockSignInWithPhoneNumber = vi.fn();
const mockSignInWithEmailAndPassword = vi.fn();
const mockCreateUserWithEmailAndPassword = vi.fn();
const mockSendPasswordResetEmail = vi.fn();
const mockSignInWithPopup = vi.fn();
const mockUpdateProfile = vi.fn();

vi.mock("firebase/auth", () => {
  class MockRecaptchaVerifier {
    clear = vi.fn();
  }
  class MockGoogleAuthProvider {
    setCustomParameters = vi.fn();
  }
  return {
    getAuth: vi.fn(() => ({})),
    RecaptchaVerifier: MockRecaptchaVerifier,
    GoogleAuthProvider: MockGoogleAuthProvider,
    signInWithPhoneNumber: (...args: any[]) => mockSignInWithPhoneNumber(...args),
    signInWithEmailAndPassword: (...args: any[]) =>
      mockSignInWithEmailAndPassword(...args),
    createUserWithEmailAndPassword: (...args: any[]) =>
      mockCreateUserWithEmailAndPassword(...args),
    sendPasswordResetEmail: (...args: any[]) =>
      mockSendPasswordResetEmail(...args),
    signInWithPopup: (...args: any[]) => mockSignInWithPopup(...args),
    updateProfile: (...args: any[]) => mockUpdateProfile(...args),
    onAuthStateChanged: vi.fn(() => () => {}),
    signOut: vi.fn(),
  };
});

// Mock firebase/firestore
const mockAddDoc = vi.fn();
const mockSetDoc = vi.fn();
const mockCollection = vi.fn((_db: any, ...path: string[]) => ({ path: path.join("/") }));
const mockDoc = vi.fn((_db: any, ...path: string[]) => ({ path: path.join("/") }));

vi.mock("firebase/firestore", () => ({
  getFirestore: vi.fn(() => ({})),
  collection: (...args: any[]) => mockCollection(...args),
  doc: (...args: any[]) => mockDoc(...args),
  addDoc: (...args: any[]) => mockAddDoc(...args),
  setDoc: (...args: any[]) => mockSetDoc(...args),
  serverTimestamp: vi.fn(() => "SERVER_TIMESTAMP"),
  getDoc: vi.fn(),
  onSnapshot: vi.fn(() => () => {}),
  query: vi.fn(),
  where: vi.fn(),
  limit: vi.fn(),
}));

import { LoginPage } from "../../components/LoginPage";
import { ShopSetupWizard } from "../../components/ShopSetupWizard";
import LandingPage from "../../components/LandingPage";
import { AuthSessionProvider } from "../../contexts/AuthSessionContext";

function LocationDisplay() {
  const location = useLocation();
  return <div data-testid="location-display">{location.pathname + location.search}</div>;
}

describe("Unified Phone OTP Authentication & Guided Shop Setup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  it("LandingPage routes Start Free to /login?mode=signup and quick-start form forwards phone & shopName", () => {
    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/login" element={<LocationDisplay />} />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>,
    );

    // Fill quick-start form with valid values (scoped to #waitlist)
    const waitlistSection = document.getElementById("waitlist")!;
    const waitlist = within(waitlistSection);
    fireEvent.change(waitlist.getByLabelText(/Full Name/i), {
      target: { value: "Ramesh Kumar" },
    });
    fireEvent.change(waitlist.getByLabelText(/WhatsApp Number/i), {
      target: { value: "9829012345" },
    });
    fireEvent.change(waitlist.getByLabelText(/Shop Name/i), {
      target: { value: "Krishna Enterprises" },
    });

    fireEvent.click(waitlist.getByRole("button", { name: /START FREE SHOP SETUP/i }));

    const loc = screen.getByTestId("location-display").textContent || "";
    expect(loc).toContain("/login?");
    expect(loc).toContain("mode=signup");
    expect(loc).toContain("phone=9829012345");
    expect(loc).toContain("shopName=Krishna+Enterprises");
  });

  it("LoginPage uses Firebase Phone OTP (not signInWithEmailAndPassword) for 10-digit mobile numbers", async () => {
    const mockConfirm = vi.fn().mockResolvedValue({ user: { uid: "u_phone_1" } });
    mockSignInWithPhoneNumber.mockResolvedValue({ confirm: mockConfirm });

    render(
      <HelmetProvider>
        <AuthSessionProvider>
          <MemoryRouter initialEntries={["/login?mode=signup&phone=9829012345&shopName=Krishna%20Store"]}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/dashboard" element={<div>Dashboard Reached</div>} />
            </Routes>
          </MemoryRouter>
        </AuthSessionProvider>
      </HelmetProvider>,
    );

    const mobileInput = screen.getByLabelText(/Mobile Number/i) as HTMLInputElement;
    expect(mobileInput.value).toBe("9829012345");

    fireEvent.click(screen.getByRole("button", { name: /Send 6-Digit OTP/i }));

    await waitFor(() => {
      expect(mockSignInWithPhoneNumber).toHaveBeenCalledTimes(1);
    });
    expect(mockSignInWithPhoneNumber.mock.calls[0][1]).toBe("+919829012345");
    expect(mockSignInWithEmailAndPassword).not.toHaveBeenCalled();

    const otpInput = await screen.findByLabelText(/Enter 6-Digit OTP/i);
    fireEvent.change(otpInput, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: /Verify & Continue/i }));

    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledWith("123456");
    });
  });

  it("LoginPage Email tab supports Sign In, Create Account, and Forgot Password", async () => {
    mockSendPasswordResetEmail.mockResolvedValue(undefined);

    render(
      <HelmetProvider>
        <AuthSessionProvider>
          <MemoryRouter initialEntries={["/login"]}>
            <LoginPage />
          </MemoryRouter>
        </AuthSessionProvider>
      </HelmetProvider>,
    );

    fireEvent.click(screen.getByRole("tab", { name: /^Email$/i }));
    expect(screen.getByRole("button", { name: /Sign In with Email/i })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Create Account/i }));
    expect(screen.getByLabelText(/Full Name/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Forgot Password\?/i }));
    fireEvent.change(screen.getByLabelText(/Email Address/i), {
      target: { value: "merchant@shop.in" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Send Reset Link/i }));

    await waitFor(() => {
      expect(mockSendPasswordResetEmail).toHaveBeenCalledWith(
        expect.anything(),
        "merchant@shop.in",
      );
    });
  });

  it("ShopSetupWizard creates a clean store with totalSales: 0 and totalUdhaar: 0", async () => {
    mockAddDoc.mockResolvedValue({ id: "store_clean_123" });
    mockSetDoc.mockResolvedValue(undefined);
    const onComplete = vi.fn();

    render(
      <ShopSetupWizard
        user={{ uid: "uid_new_1", phoneNumber: "+919829012345", displayName: "Ramesh" } as any}
        onComplete={onComplete}
      />,
    );

    // Step 1: Shop details
    fireEvent.change(screen.getByLabelText(/Shop Name/i), {
      target: { value: "Ramesh Medicals" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Continue to Shop Type/i }));

    // Step 2: Pick Pharmacy template
    fireEvent.click(screen.getByRole("radio", { name: /Pharmacy/i }));
    fireEvent.click(screen.getByRole("button", { name: /Launch My Shop/i }));

    await waitFor(() => {
      expect(onComplete).toHaveBeenCalledWith("store_clean_123");
    });

    // First addDoc call creates the store doc
    const storeCreatePayload = mockAddDoc.mock.calls[0][1];
    expect(storeCreatePayload.name).toBe("Ramesh Medicals");
    expect(storeCreatePayload.whatsappNumber).toBe("+919829012345");
    expect(storeCreatePayload.businessType).toBe("pharmacy");
    expect(storeCreatePayload.totalSales).toBe(0);
    expect(storeCreatePayload.totalUdhaar).toBe(0);

    // Ensure merchants/{uid} was written with the new storeId
    expect(mockSetDoc).toHaveBeenCalledTimes(1);
    expect(mockSetDoc.mock.calls[0][1].storeId).toBe("store_clean_123");
  });
});
