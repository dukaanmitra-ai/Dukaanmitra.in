import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { Button } from "../Button";
import { Input } from "../Input";
import { Card } from "../Card";

describe("UI primitives (React 19 ref props)", () => {
  describe("Button", () => {
    it("forwards object refs to the underlying button element", () => {
      const ref = React.createRef<HTMLButtonElement>();
      render(<Button ref={ref}>Save</Button>);

      expect(ref.current).toBeInstanceOf(HTMLButtonElement);
      expect(ref.current).toBe(screen.getByRole("button", { name: "Save" }));
    });

    it("forwards callback refs to the underlying button element", () => {
      const refCallback = vi.fn<(node: HTMLButtonElement | null) => void>();
      render(<Button ref={refCallback}>Submit</Button>);

      expect(refCallback).toHaveBeenCalledTimes(1);
      expect(refCallback.mock.calls[0][0]).toBeInstanceOf(HTMLButtonElement);
    });

    it("sets aria-busy and disables the button when isLoading is true", () => {
      render(<Button isLoading>Loading</Button>);

      const button = screen.getByRole("button");
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute("aria-busy", "true");
    });

    it("renders leftIcon and rightIcon when not loading", () => {
      render(
        <Button
          leftIcon={<span data-testid="left-icon">L</span>}
          rightIcon={<span data-testid="right-icon">R</span>}
        >
          Action
        </Button>,
      );

      expect(screen.getByTestId("left-icon")).toBeInTheDocument();
      expect(screen.getByTestId("right-icon")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Action/i })).toBeEnabled();
    });
  });

  describe("Input", () => {
    it("forwards object refs to the underlying input element", () => {
      const ref = React.createRef<HTMLInputElement>();
      render(<Input ref={ref} label="Store Name" placeholder="My Kirana" />);

      expect(ref.current).toBeInstanceOf(HTMLInputElement);
      expect(ref.current).toBe(screen.getByLabelText("Store Name"));
    });

    it("forwards callback refs to the underlying input element", () => {
      const refCallback = vi.fn<(node: HTMLInputElement | null) => void>();
      render(<Input ref={refCallback} aria-label="Phone" />);

      expect(refCallback).toHaveBeenCalledTimes(1);
      expect(refCallback.mock.calls[0][0]).toBeInstanceOf(HTMLInputElement);
    });

    it("renders error state with aria-invalid, role=alert, and aria-describedby", () => {
      render(
        <Input
          id="gst-input"
          label="GSTIN"
          error="Invalid GST number"
          helperText="15 character code"
        />,
      );

      const input = screen.getByLabelText("GSTIN");
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent("Invalid GST number");
      expect(alert).toHaveAttribute("id", "gst-input-error");
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(input).toHaveAttribute(
        "aria-describedby",
        expect.stringContaining("gst-input-error"),
      );
      expect(screen.queryByText("15 character code")).not.toBeInTheDocument();
    });

    it("renders helperText and links aria-describedby when no error is present", () => {
      render(
        <Input
          id="phone-input"
          label="Phone Number"
          helperText="10-digit mobile number"
        />,
      );

      const input = screen.getByLabelText("Phone Number");
      const helper = screen.getByText("10-digit mobile number");
      expect(helper).toHaveAttribute("id", "phone-input-helper");
      expect(input).toHaveAttribute("aria-invalid", "false");
      expect(input).toHaveAttribute("aria-describedby", "phone-input-helper");
    });
  });

  describe("Card and compound subcomponents", () => {
    it("preserves Card displayName on the compound root", () => {
      expect(Card.displayName).toBe("Card");
    });

    it("forwards object refs to Card and all Card.* subcomponents", () => {
      const cardRef = React.createRef<HTMLDivElement>();
      const headerRef = React.createRef<HTMLDivElement>();
      const titleRef = React.createRef<HTMLHeadingElement>();
      const descRef = React.createRef<HTMLParagraphElement>();
      const contentRef = React.createRef<HTMLDivElement>();
      const footerRef = React.createRef<HTMLDivElement>();

      render(
        <Card ref={cardRef} variant="flat" data-testid="card-root">
          <Card.Header ref={headerRef}>
            <Card.Title ref={titleRef}>Daily Sales</Card.Title>
            <Card.Description ref={descRef}>Summary for today</Card.Description>
          </Card.Header>
          <Card.Content ref={contentRef}>Body content</Card.Content>
          <Card.Footer ref={footerRef}>Footer actions</Card.Footer>
        </Card>,
      );

      expect(cardRef.current).toBeInstanceOf(HTMLDivElement);
      expect(cardRef.current).toBe(screen.getByTestId("card-root"));
      expect(headerRef.current).toBeInstanceOf(HTMLDivElement);
      expect(titleRef.current).toBeInstanceOf(HTMLHeadingElement);
      expect(titleRef.current?.tagName).toBe("H3");
      expect(titleRef.current).toHaveTextContent("Daily Sales");
      expect(descRef.current).toBeInstanceOf(HTMLParagraphElement);
      expect(descRef.current).toHaveTextContent("Summary for today");
      expect(contentRef.current).toBeInstanceOf(HTMLDivElement);
      expect(contentRef.current).toHaveTextContent("Body content");
      expect(footerRef.current).toBeInstanceOf(HTMLDivElement);
      expect(footerRef.current).toHaveTextContent("Footer actions");
    });

    it("forwards callback refs to Card and subcomponents", () => {
      const cardCb = vi.fn<(node: HTMLDivElement | null) => void>();
      const titleCb = vi.fn<(node: HTMLHeadingElement | null) => void>();
      const descCb = vi.fn<(node: HTMLParagraphElement | null) => void>();

      render(
        <Card ref={cardCb}>
          <Card.Header>
            <Card.Title ref={titleCb}>Inventory</Card.Title>
            <Card.Description ref={descCb}>Low stock alerts</Card.Description>
          </Card.Header>
        </Card>,
      );

      expect(cardCb).toHaveBeenCalledTimes(1);
      expect(cardCb.mock.calls[0][0]).toBeInstanceOf(HTMLDivElement);
      expect(titleCb).toHaveBeenCalledTimes(1);
      expect(titleCb.mock.calls[0][0]).toBeInstanceOf(HTMLHeadingElement);
      expect(descCb).toHaveBeenCalledTimes(1);
      expect(descCb.mock.calls[0][0]).toBeInstanceOf(HTMLParagraphElement);
    });
  });
});
