"use client";

import dynamic from "next/dynamic";
import { usePathname } from "@/i18n/routing";

const ChatAssistant = dynamic(() => import("@/components/chat/chat-assistant"), {
  ssr: false,
});
const Mitraa = dynamic(() => import("@/components/robot"), { ssr: false });

export function MarketingWidgets() {
  const pathname = usePathname();
  if (pathname?.startsWith("/dashboard") || pathname?.startsWith("/demo")) {
    return null;
  }
  return (
    <>
      <ChatAssistant />
      <Mitraa />
    </>
  );
}
