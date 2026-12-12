"use client";

import React from "react";
import { usePathname } from "@/i18n/routing";
import Header from "@/components/layout/header";
import Footer from "@/components/layout/footer";
import HoldVerificationGate from "@/components/security/hold-verification-gate";
import { FirebaseClientProvider } from "@/firebase/client-provider";
import dynamic from "next/dynamic";

const ChatAssistant = dynamic(() => import("@/components/chat/chat-assistant"), { ssr: false });
const Mitraa = dynamic(() => import("@/components/robot"), { ssr: false });

/**
 * Renders the marketing shell (FirebaseClientProvider, Header, Footer,
 * HoldVerificationGate, ChatAssistant) on landing/marketing routes, while
 * rendering consumer storefront routes (/shop/*) directly with their own
 * clean mercantile header and footer backed by core-engine.
 */
export default function SiteShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isStorefront = pathname === "/shop" || pathname.startsWith("/shop/");

  if (isStorefront) {
    return <>{children}</>;
  }

  return (
    <FirebaseClientProvider>
      <HoldVerificationGate>
        <Header />
        <main className="flex-1">{children}</main>
        <Footer />
        <ChatAssistant />
        <Mitraa />
      </HoldVerificationGate>
    </FirebaseClientProvider>
  );
}
