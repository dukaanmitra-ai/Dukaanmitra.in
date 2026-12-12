import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./Dialog";
import Layout from "../Layout";

const mockLogout = vi.fn().mockResolvedValue(undefined);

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
    logout: mockLogout,
  }),
}));

describe("Radix Dialog & Drawer accessibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("Dialog primitive", () => {
    it("does not mount dialog content when closed", () => {
      render(
        <Dialog open={false} onOpenChange={vi.fn()}>
          <DialogContent>
            <DialogTitle>Test Dialog</DialogTitle>
            <DialogDescription>Dialog description</DialogDescription>
          </DialogContent>
        </Dialog>,
      );
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("exposes dialog role, aria-modal, labelledby heading, labeled close button, and closes on Escape", () => {
      const onOpenChange = vi.fn();
      render(
        <Dialog open={true} onOpenChange={onOpenChange}>
          <DialogContent closeLabel="Close test dialog">
            <DialogTitle asChild>
              <h3>Accessible Modal Heading</h3>
            </DialogTitle>
            <DialogDescription className="sr-only">
              Modal description for screen readers
            </DialogDescription>
            <button type="button">Action</button>
          </DialogContent>
        </Dialog>,
      );

      const dialog = screen.getByRole("dialog", {
        name: /accessible modal heading/i,
      });
      expect(dialog).toBeInTheDocument();
      expect(dialog).toHaveAttribute("aria-modal", "true");
      const labelledBy = dialog.getAttribute("aria-labelledby");
      expect(labelledBy).toBeTruthy();
      const heading = document.getElementById(labelledBy!);
      expect(heading?.tagName).toBe("H3");
      expect(heading).toHaveTextContent(/accessible modal heading/i);

      const closeBtn = screen.getByRole("button", {
        name: /close test dialog/i,
      });
      expect(closeBtn).toBeInTheDocument();

      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  describe("Layout mobile drawers", () => {
    it("unmounts closed public mobile drawer and opens an accessible dialog on click", async () => {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <Layout>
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
