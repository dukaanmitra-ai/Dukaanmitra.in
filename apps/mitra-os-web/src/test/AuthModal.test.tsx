import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const mockCreateUserWithEmailAndPassword = vi.fn();
const mockSignInWithEmailAndPassword = vi.fn();
const mockSendEmailVerification = vi.fn();
const mockUpdateProfile = vi.fn();

vi.mock("firebase/auth", () => ({
  signInWithPopup: vi.fn(),
  GoogleAuthProvider: vi.fn(),
  signInWithRedirect: vi.fn(),
  signInWithEmailAndPassword: (...args: unknown[]) =>
    mockSignInWithEmailAndPassword(...args),
  createUserWithEmailAndPassword: (...args: unknown[]) =>
    mockCreateUserWithEmailAndPassword(...args),
  sendEmailVerification: (...args: unknown[]) =>
    mockSendEmailVerification(...args),
  sendPasswordResetEmail: vi.fn(),
  updateProfile: (...args: unknown[]) => mockUpdateProfile(...args),
}));

vi.mock("../../firebase", () => ({
  auth: { currentUser: null },
}));

import { AuthModal } from "../../components/ui/AuthModal";

describe("AuthModal email verification flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls sendEmailVerification on email signup and prompts user to verify before creating a store", async () => {
    const mockUser = { uid: "new-user-1", email: "merchant@example.com", emailVerified: false };
    mockCreateUserWithEmailAndPassword.mockResolvedValue({ user: mockUser });
    mockUpdateProfile.mockResolvedValue(undefined);
    mockSendEmailVerification.mockResolvedValue(undefined);

    const onClose = vi.fn();
    render(<AuthModal isOpen={true} onClose={onClose} />);

    fireEvent.click(screen.getByText("Create Account"));

    fireEvent.change(
      screen.getByPlaceholderText("E.g., Amit Sharma / Sharma General Store"),
      { target: { value: "Sharma General Store" } },
    );
    fireEvent.change(screen.getByPlaceholderText("name@store.com"), {
      target: { value: "merchant@example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("••••••••"), {
      target: { value: "securePass123" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Register Now" }));

    await waitFor(() => {
      expect(mockCreateUserWithEmailAndPassword).toHaveBeenCalledTimes(1);
      expect(mockUpdateProfile).toHaveBeenCalledWith(mockUser, {
        displayName: "Sharma General Store",
      });
      expect(mockSendEmailVerification).toHaveBeenCalledWith(mockUser);
    });

    expect(
      await screen.findByText(/Please verify your email before creating a store/i),
    ).toBeInTheDocument();
    expect(screen.getByText("Resend Verification Email")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("prompts unverified users on login and does not close the modal", async () => {
    const mockUser = { uid: "unverified-1", email: "merchant@example.com", emailVerified: false };
    mockSignInWithEmailAndPassword.mockResolvedValue({ user: mockUser });

    const onClose = vi.fn();
    render(<AuthModal isOpen={true} onClose={onClose} />);

    fireEvent.change(screen.getByPlaceholderText("name@store.com"), {
      target: { value: "merchant@example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("••••••••"), {
      target: { value: "securePass123" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Access Console" }));

    expect(
      await screen.findByText(/Please verify your email address before creating a store/i),
    ).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes the modal on login when email is verified", async () => {
    const mockUser = { uid: "verified-1", email: "verified@example.com", emailVerified: true };
    mockSignInWithEmailAndPassword.mockResolvedValue({ user: mockUser });

    const onClose = vi.fn();
    render(<AuthModal isOpen={true} onClose={onClose} />);

    fireEvent.change(screen.getByPlaceholderText("name@store.com"), {
      target: { value: "verified@example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("••••••••"), {
      target: { value: "securePass123" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Access Console" }));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
