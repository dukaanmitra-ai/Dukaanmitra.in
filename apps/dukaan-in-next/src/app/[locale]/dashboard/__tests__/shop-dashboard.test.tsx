import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enDashboardMessages from "../../../../../messages/en/dashboard.json";

vi.mock("lucide-react", () => {
  const Icon = (props: React.SVGProps<SVGSVGElement>) => <svg {...props} />;
  return {
    Home: Icon,
    Receipt: Icon,
    Users: Icon,
    BrainCircuit: Icon,
    Zap: Icon,
    CreditCard: Icon,
    Sparkles: Icon,
    Loader2: Icon,
    Clock: Icon,
  };
});

vi.mock("@/firebase", () => ({
  useAuth: () => ({}),
  useFirestore: () => ({}),
  useMemoFirebase: (factory: () => unknown) => factory(),
  useDoc: () => ({
    data: { id: "shop-1", name: "Sharma Kirana" },
    isLoading: false,
  }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock("@/lib/razorpay-checkout", () => ({
  startRazorpayCheckout: vi.fn(),
}));

vi.mock("firebase/firestore", () => ({
  doc: vi.fn(() => ({ path: "shops/shop-1" })),
}));

vi.mock("@/components/ui/tabs", () => ({
  Tabs: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
  TabsList: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div role="tablist" {...props}>
      {children}
    </div>
  ),
  TabsTrigger: ({
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { value: string }) => (
    <button type="button" role="tab" {...props}>
      {children}
    </button>
  ),
  TabsContent: ({
    children,
    ...props
  }: React.HTMLAttributes<HTMLDivElement> & { value: string }) => (
    <div role="tabpanel" {...props}>
      {children}
    </div>
  ),
}));

vi.mock("@/components/ui/card", () => ({
  Card: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CardContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CardHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CardTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
}));

vi.mock("../analytics-tab", () => ({ default: () => <div>Analytics Panel</div> }));
vi.mock("../insights-tab", () => ({ default: () => <div>Insights Panel</div> }));
vi.mock("../customers-tab", () => ({ default: () => <div>Customers Panel</div> }));
vi.mock("../ledger-tab", () => ({ default: () => <div>Ledger Panel</div> }));
vi.mock("../automation-tab", () => ({ default: () => <div>Automation Panel</div> }));
vi.mock("../shop-details", () => ({ default: () => <div>Shop Details Panel</div> }));

import ShopDashboard from "../shop-dashboard";

afterEach(() => {
  cleanup();
});

describe("ShopDashboard TabsTrigger accessibility", () => {
  it("exposes accessible names and visible labels for all six dashboard tabs", () => {
    render(
      <NextIntlClientProvider locale="en" messages={enDashboardMessages}>
        <ShopDashboard shopId="shop-1" />
      </NextIntlClientProvider>
    );

    const expectedLabels = [
      "Overview",
      "Ledger",
      "Customers",
      "Smart Alerts",
      "Automation",
      "Plan & Billing",
    ];

    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(expectedLabels.length);

    for (const label of expectedLabels) {
      const tab = screen.getByRole("tab", { name: label });
      expect(tab).toBeTruthy();
      expect(tab.getAttribute("aria-label")).toBe(label);
      expect(tab.textContent).toContain(label);
    }
  });
});
