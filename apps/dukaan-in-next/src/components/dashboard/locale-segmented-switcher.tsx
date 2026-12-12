"use client";

import { useLocale } from "next-intl";
import { usePathname, useRouter } from "@/i18n/routing";

const LOCALES = [
  { code: "en", label: "EN", name: "English" },
  { code: "hi", label: "हिं", name: "Hindi" },
  { code: "mr", label: "मर", name: "Marathi" },
] as const;

export function LocaleSegmentedSwitcher() {
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();

  const handleSwitch = (nextLocale: string) => {
    if (nextLocale === locale) return;
    router.replace(pathname || "/", { locale: nextLocale as "en" | "hi" | "mr" });
  };

  return (
    <div
      aria-label="Language Switcher"
      role="group"
      className="inline-flex items-center p-1 rounded-full bg-slate-100 border border-slate-200/80"
    >
      {LOCALES.map((item) => {
        const isActive = locale === item.code;
        return (
          <button
            key={item.code}
            type="button"
            aria-pressed={isActive}
            aria-label={item.name}
            onClick={() => handleSwitch(item.code)}
            className={
              isActive
                ? "px-3 py-1 rounded-full text-xs font-bold bg-white text-[#5B45FF] shadow-sm transition-all"
                : "px-3 py-1 rounded-full text-xs font-semibold text-slate-600 hover:text-slate-900 transition-all"
            }
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
