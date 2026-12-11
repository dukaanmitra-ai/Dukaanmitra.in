import { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import { routing } from "@/i18n/routing";
import DashboardGuard from "./dashboard-guard";

type AppLocale = (typeof routing.locales)[number];

/**
 * Main dashboard layout (Server Component).
 * Scopes Dashboard translation messages to the dashboard route group so they
 * do not inflate the public landing page client payload.
 */
export default async function DashboardLayout({
  children,
  params: { locale },
}: {
  children: ReactNode;
  params: { locale: string };
}) {
  const resolvedLocale: AppLocale = routing.locales.includes(locale as AppLocale)
    ? (locale as AppLocale)
    : routing.defaultLocale;
  const allMessages = await getMessages();
  const dashboardMessages = {
    Dashboard: allMessages.Dashboard,
  };

  return (
    <NextIntlClientProvider locale={resolvedLocale} messages={dashboardMessages}>
      <DashboardGuard>{children}</DashboardGuard>
    </NextIntlClientProvider>
  );
}
