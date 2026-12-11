import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AuthModal } from "./AuthModal";
import Layout from "../Layout";

const mockSignInWithEmailAndPassword = vi.fn();
const mockSendPasswordResetEmail = vi.fn();

vi.mock("../../firebase", () => ({
  auth: {},
}));

vi.mock("firebase/auth", () => ({
  GoogleAuthProvider: vi.fn().mockImplementation(() => ({
    setCustomParameters: vi.fn(),
  })),
  signInWithPopup: vi.fn(),
  signInWithRedirect: vi.fn(),
  signInWithEmailAndPassword: (...args: unknown[]) =>
    mockSignInWithEmailAndPassword(...args),
  createUserWithEmailAndPassword: vi.fn(),
  sendPasswordResetEmail: (...args: unknown[]) =>
    mockSendPasswordResetEmail(...args),
  updateProfile: vi.fn(),
  signOut: vi.fn(),
}));

describe("Radix Dialog & Drawer accessibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("AuthModal", () => {
    it("does not mount dialog content when closed", () => {
      render(<AuthModal isOpen={false} onClose={vi.fn()} />);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("exposes dialog role, labelledby heading, labeled close button, and closes on Escape", () => {
      const onClose = vi.fn();
      render(<AuthModal isOpen={true} onClose={onClose} />);

      const dialog = screen.getByRole("dialog", {
        name: /merchant portal sign in/i,
      });
      expect(dialog).toBeInTheDocument();
      expect(dialog).toHaveAttribute("aria-modal", "true");
      const labelledBy = dialog.getAttribute("aria-labelledby");
      expect(labelledBy).toBeTruthy();
      const heading = document.getElementById(labelledBy!);
      expect(heading?.tagName).toBe("H3");
      expect(heading).toHaveTextContent(/merchant portal sign in/i);

      const closeBtn = screen.getByRole("button", {
        name: /close sign in modal/i,
      });
      expect(closeBtn).toBeInTheDocument();

      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("renders role=alert with aria-live=assertive on authentication error", async () => {
      mockSignInWithEmailAndPassword.mockRejectedValueOnce({
        code: "auth/invalid-credential",
      });

      render(<AuthModal isOpen={true} onClose={vi.fn()} />);

      fireEvent.change(screen.getByLabelText(/email address/i), {
        target: { value: "merchant@store.com" },
      });
      fireEvent.change(screen.getByLabelText(/secure password/i), {
        target: { value: "wrongpass" },
      });
      fireEvent.click(screen.getByRole("button", { name: /access console/i }));

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveAttribute("aria-live", "assertive");
      expect(alert).toHaveTextContent(/invalid email or password/i);
    });

    it("renders role=status with aria-live=polite on success banner", async () => {
      mockSendPasswordResetEmail.mockResolvedValueOnce(undefined);

      render(<AuthModal isOpen={true} onClose={vi.fn()} />);

      fireEvent.click(
        screen.getByRole("button", { name: /forgot password\?/i }),
      );
      fireEvent.change(screen.getByLabelText(/email address/i), {
        target: { value: "merchant@store.com" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: /request reset link/i }),
      );

      const status = await screen.findByRole("status");
      expect(status).toHaveAttribute("aria-live", "polite");
      expect(status).toHaveTextContent(/password reset email sent/i);
    });
  });

  describe("Layout mobile drawers", () => {
    it("unmounts closed public mobile drawer and opens an accessible dialog on click", async () => {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <Layout onLogin={vi.fn()}>
            <div>Public Content</div>
          </Layout>
        </MemoryRouter>,
      );

      const trigger = screen.getByRole("button", {
        name: /open navigation menu/i,
      });
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /close navigation menu/i }),
      ).not.toBeInTheDocument();

      fireEvent.click(trigger);

      const drawer = await screen.findByRole("dialog", {
        name: /main navigation/i,
      });
      expect(drawer).toBeInTheDocument();
      expect(drawer).toHaveAttribute("aria-modal", "true");
      expect(trigger).toHaveAttribute("aria-expanded", "true");
      expect(
        screen.getByRole("button", { name: /close navigation menu/i }),
      ).toBeInTheDocument();

      fireEvent.keyDown(drawer, { key: "Escape" });

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });
      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });

    it("unmounts closed authenticated mobile drawer and opens an accessible dialog on click", async () => {
      render(
        <MemoryRouter initialEntries={["/dashboard"]}>
          <Layout>
            <div>Dashboard Content</div>
          </Layout>
        </MemoryRouter>,
      );

      const trigger = screen.getByRole("button", {
        name: /open navigation menu/i,
      });
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

      fireEvent.click(trigger);

      const drawer = await screen.findByRole("dialog", {
        name: /dukaanmitra/i,
      });
      expect(drawer).toBeInTheDocument();
      expect(drawer).toHaveAttribute("aria-modal", "true");
      expect(trigger).toHaveAttribute("aria-expanded", "true");
      expect(
        screen.getByRole("button", { name: /close navigation menu/i }),
      ).toBeInTheDocument();

      fireEvent.keyDown(drawer, { key: "Escape" });

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });
      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });
  });
});
