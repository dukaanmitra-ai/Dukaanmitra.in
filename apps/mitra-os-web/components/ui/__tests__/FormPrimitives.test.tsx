import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { Input } from "../Input";
import { Textarea } from "../Textarea";
import { FormAlert } from "../FormAlert";
import { LoginPage } from "../../LoginPage";
import Contact from "../../Contact";
import { WhatsAppSimulation } from "../../WhatsAppSimulation";

vi.mock("../../../firebase", () => ({
  auth: {},
  db: {},
}));

vi.mock("../../../contexts/AuthSessionContext", () => ({
  useAuthSession: () => ({
    startDemoSession: vi.fn(),
  }),
}));

vi.mock("firebase/auth", () => ({
  GoogleAuthProvider: vi.fn(),
  sendEmailVerification: vi.fn(),
  signInWithPopup: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
}));

describe("Shared form primitives", () => {
  it("renders Input with bound label, helper text, and error alert", () => {
    const { rerender } = render(
      <Input label="Shop Name" helperText="Enter your registered shop name" />,
    );

    const input = screen.getByLabelText("Shop Name");
    expect(input).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-describedby", `${input.id}-helper`);
    expect(screen.getByText("Enter your registered shop name")).toHaveAttribute(
      "id",
      `${input.id}-helper`,
    );

    rerender(
      <Input
        label="Shop Name"
        variant="dark"
        error="Shop name is required"
        helperText="Enter your registered shop name"
      />,
    );

    const invalidInput = screen.getByLabelText("Shop Name");
    expect(invalidInput).toHaveAttribute("aria-invalid", "true");
    expect(invalidInput).toHaveAttribute(
      "aria-describedby",
      `${invalidInput.id}-error`,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Shop name is required");
    expect(alert).toHaveAttribute("id", `${invalidInput.id}-error`);
  });

  it("supports labelHidden with sr-only and leftAddon slot on Input", () => {
    render(
      <Input
        label="WhatsApp Number"
        labelHidden
        leftAddon={<span>+91</span>}
        placeholder="98XXXXXX00"
      />,
    );

    const input = screen.getByLabelText("WhatsApp Number");
    expect(input).toBeInTheDocument();
    const label = document.querySelector(`label[for="${input.id}"]`);
    expect(label).toHaveClass("sr-only");
    expect(screen.getByText("+91")).toBeInTheDocument();
  });

  it("renders Textarea with bound label, variant, and error attributes", () => {
    render(
      <Textarea
        variant="dark"
        label="How can we help you grow?"
        error="Message is too short"
      />,
    );

    const textarea = screen.getByLabelText("How can we help you grow?");
    expect(textarea.tagName).toBe("TEXTAREA");
    expect(textarea).toHaveAttribute("aria-invalid", "true");
    expect(textarea).toHaveAttribute("aria-describedby", `${textarea.id}-error`);
    expect(screen.getByRole("alert")).toHaveTextContent("Message is too short");
  });

  it("renders FormAlert in error (role=alert) and status (role=status) modes with decorative icons hidden", () => {
    const { rerender, container } = render(
      <FormAlert variant="error">Invalid credentials</FormAlert>,
    );

    const errorAlert = screen.getByRole("alert");
    expect(errorAlert).toHaveTextContent("Invalid credentials");
    expect(container.querySelector("svg")).toHaveAttribute(
      "aria-hidden",
      "true",
    );

    rerender(
      <FormAlert variant="status" title="Thank You!">
        Request received.
      </FormAlert>,
    );

    const statusAlert = screen.getByRole("status");
    expect(statusAlert).toHaveTextContent("Thank You!");
    expect(statusAlert).toHaveTextContent("Request received.");
    expect(container.querySelector("svg")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });
});

describe("Migrated public forms", () => {
  it("LoginPage labels credential inputs and announces empty submit error with role=alert", () => {
    render(
      <HelmetProvider>
        <MemoryRouter>
          <LoginPage />
        </MemoryRouter>
      </HelmetProvider>,
    );

    expect(screen.getByLabelText("Email Address")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();

    const form = document.getElementById("merchant-login-form") as HTMLFormElement;
    fireEvent.submit(form);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Please enter your email address and password.",
    );
  });

  it("Contact labels all fields and announces submission confirmation with role=status", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          leadId: "DM-20261211-FORM01",
          referenceId: "DM-20261211-FORM01",
          webhookStatus: "delivered",
          message: "Saved",
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(
      <HelmetProvider>
        <MemoryRouter>
          <Contact />
        </MemoryRouter>
      </HelmetProvider>,
    );

    const nameInput = screen.getByLabelText("Your Name");
    const phoneInput = screen.getByLabelText("WhatsApp Number");
    const businessInput = screen.getByLabelText("Shop or Company Name");
    const emailInput = screen.getByLabelText("Work Email");
    const planSelect = screen.getByLabelText("Plan Interest");
    const messageTextarea = screen.getByLabelText("Message");

    expect(nameInput).toBeRequired();
    expect(phoneInput).toBeRequired();
    expect(businessInput).toBeInTheDocument();
    expect(emailInput).toBeInTheDocument();
    expect(planSelect).toBeInTheDocument();
    expect(messageTextarea).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent(
      /fields marked with \* are required/i,
    );

    fireEvent.change(nameInput, { target: { value: "Sharma Kirana" } });
    fireEvent.change(phoneInput, { target: { value: "9829012345" } });
    fireEvent.click(screen.getByRole("button", { name: /send request/i }));

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent("Request Confirmed!");
    });
    fetchSpy.mockRestore();
  });

  it("WhatsAppSimulation exposes an accessible name for its chat input", () => {
    render(<WhatsAppSimulation storeId="demo-store" />);
    expect(
      screen.getByLabelText("Type a Munim AI command"),
    ).toBeInTheDocument();
  });
});
