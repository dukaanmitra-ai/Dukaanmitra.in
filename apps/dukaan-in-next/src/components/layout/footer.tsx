"use client";

import { Link, usePathname } from "@/i18n/routing";
import { Twitter, MessageSquare, ShieldCheck, Globe } from "lucide-react";
import { Button } from "../ui/button";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { SUPPORT_CONFIG, getWhatsAppSupportUrl } from "@/lib/support-config";

export default function Footer() {
  const t = useTranslations("Footer");
  const pathname = usePathname();
  const [year, setYear] = useState<number>(2026);

  useEffect(() => {
    setYear(new Date().getFullYear());
  }, []);

  if (pathname?.startsWith('/dashboard') || pathname?.startsWith('/demo')) {
    return null;
  }

  return (
    <footer className="relative bg-[#050505] border-t border-white/5 overflow-hidden">
      <div className="noise absolute inset-0 opacity-[0.03]" />
      <div className="container py-12 md:py-20 relative z-10">
        <div className="grid grid-cols-2 md:grid-cols-12 gap-10">
          <div className="col-span-2 md:col-span-4 space-y-6">
            <Link href="/" className="flex items-center gap-3 cursor-pointer mb-4 w-fit">
              <div className="w-10 h-10 bg-primary rounded-xl flex items-center justify-center shadow-lg glow-primary">
                <span className="text-black text-2xl font-black">D</span>
              </div>
              <span className="text-2xl font-black tracking-tighter text-white uppercase">
                DukaanMitra
              </span>
            </Link>
            <p className="text-muted-foreground text-sm max-w-sm font-medium leading-relaxed">
              {t("description")}
            </p>

            {/* Trust Badges in Footer */}
            <div className="grid grid-cols-2 gap-4 pt-2">
              <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-muted-foreground border border-white/5 p-2 rounded-lg glass-dark">
                <ShieldCheck size={14} className="text-primary shrink-0" />
                <span>{t("badges.private")}</span>
              </div>
              <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-muted-foreground border border-white/5 p-2 rounded-lg glass-dark">
                <Globe size={14} className="text-primary shrink-0" />
                <span>{t("badges.madeInIndia")}</span>
              </div>
            </div>

            <div className="space-y-2 pt-4">
              <h4 className="font-bold text-foreground uppercase tracking-widest text-xs">
                {t("community")}
              </h4>
              <div className="flex items-center gap-1">
                <Button asChild size="icon" variant="ghost" className="hover:text-primary">
                  <a
                    href={SUPPORT_CONFIG.twitterUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="DukaanMitra on X (Twitter)"
                  >
                    <Twitter className="h-5 w-5" />
                  </a>
                </Button>
                <Button asChild size="icon" variant="ghost" className="hover:text-primary">
                  <a
                    href={getWhatsAppSupportUrl("Hi DukaanMitra Support, I have a question from your website.")}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="Chat with DukaanMitra on WhatsApp"
                  >
                    <MessageSquare className="h-5 w-5" />
                  </a>
                </Button>
              </div>
            </div>
          </div>

          <div className="md:col-span-2">
            <h4 className="font-bold text-foreground mb-4 uppercase tracking-wider text-xs">
              {t("columns.product")}
            </h4>
            <ul className="space-y-3 text-muted-foreground text-sm font-medium">
              <li>
                <Link href="/features" className="hover:text-primary transition-colors">
                  {t("links.features")}
                </Link>
              </li>
              <li>
                <Link href="/insights" className="hover:text-primary transition-colors">
                  {t("links.insights")}
                </Link>
              </li>
              <li>
                <Link href="/pricing" className="hover:text-primary transition-colors">
                  {t("links.pricing")}
                </Link>
              </li>
              <li>
                <Link href="/blog" className="hover:text-primary transition-colors">
                  {t("links.blog")}
                </Link>
              </li>
            </ul>
          </div>

          <div className="md:col-span-2">
            <h4 className="font-bold text-foreground mb-4 uppercase tracking-wider text-xs">
              {t("columns.resources")}
            </h4>
            <ul className="space-y-3 text-muted-foreground text-sm font-medium">
              <li>
                <Link href="/docs" className="hover:text-primary transition-colors">
                  {t("links.guides")}
                </Link>
              </li>
              <li>
                <Link href="/contact" className="hover:text-primary transition-colors">
                  {t("links.contact")}
                </Link>
              </li>
              <li>
                <Link href="/manifesto" className="hover:text-primary transition-colors">
                  {t("links.manifesto")}
                </Link>
              </li>
            </ul>
          </div>

          <div className="md:col-span-2">
            <h4 className="font-bold text-foreground mb-4 uppercase tracking-wider text-xs">
              {t("columns.legal")}
            </h4>
            <ul className="space-y-3 text-muted-foreground text-sm font-medium">
              <li>
                <Link href="/privacy-policy" className="hover:text-primary transition-colors">
                  {t("links.privacy")}
                </Link>
              </li>
              <li>
                <Link href="/terms-of-service" className="hover:text-primary transition-colors">
                  {t("links.terms")}
                </Link>
              </li>
            </ul>
          </div>

          <div className="md:col-span-2">
            <h4 className="font-bold text-foreground mb-4 uppercase tracking-wider text-xs">
              {t("columns.support")}
            </h4>
            <ul className="space-y-3 text-muted-foreground text-sm font-medium">
              <li className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-primary shrink-0" />
                <a
                  href={getWhatsAppSupportUrl("Hi DukaanMitra Support, I need help with my shop.")}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold hover:text-primary transition-colors"
                >
                  {SUPPORT_CONFIG.phoneDisplay}
                </a>
              </li>
              <li className="flex items-center gap-2 truncate">
                <a
                  href={SUPPORT_CONFIG.emailHref}
                  className="font-bold hover:text-primary transition-colors truncate"
                >
                  {SUPPORT_CONFIG.email}
                </a>
              </li>
            </ul>
          </div>
        </div>
        <div className="mt-12 md:mt-16 border-t border-white/5 pt-8 text-center text-[10px] text-muted-foreground font-black uppercase tracking-[0.2em]">
          <p>{t("copyright", { year })}</p>
        </div>
      </div>
    </footer>
  );
}
