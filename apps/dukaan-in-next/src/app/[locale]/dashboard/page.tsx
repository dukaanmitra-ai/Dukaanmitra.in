"use client";

import { useEffect, useState } from "react";
import { useUser, useAuth } from "@/firebase";
import { useRouter } from "@/i18n/routing";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Loader2, Sparkles, Gift, LogOut } from "lucide-react";
import CreateShopForm from "./create-shop-form";
import ShopDashboard from "./shop-dashboard";
import { orchestrateAI } from "@/ai/flows/orchestrator-flow";
import { useToast } from "@/hooks/use-toast";
import { LocaleSegmentedSwitcher } from "@/components/dashboard/locale-segmented-switcher";

/**
 * The consolidated Dashboard entry point.
 * Optimized for "Street SaaS" pilot.
 */
export default function DashboardPage() {
  const t = useTranslations("Dashboard.page");
  const { user, isUserLoading } = useUser();
  const auth = useAuth();
  const router = useRouter();
  const { toast } = useToast();
  const [isAiLoading, setIsAiLoading] = useState(false);

  useEffect(() => {
    if (!isUserLoading && !user) {
      router.replace('/login');
    }
  }, [isUserLoading, user, router]);

  const handleSignOut = async () => {
    if (auth) {
      await auth.signOut();
      router.push("/");
    }
  };

  const handleReferral = () => {
    toast({
      title: t("referralTitle"),
      description: t("referralDesc"),
    });
  };

  const handleGetAiAdvice = async () => {
    if (!user) return;
    setIsAiLoading(true);
    try {
      const result = await orchestrateAI({
        userId: user.uid,
        message: "Analyze my recent sales and give me 3 growth tips.",
      });
      const previewText =
        typeof (result as any)?.final_answer === "string"
          ? (result as any).final_answer
          : String(result.summary || "");
      toast({
        title: t("aiReadyTitle"),
        description: previewText.substring(0, 100) + "...",
      });
    } catch (error) {
      toast({
        title: t("aiErrorTitle"),
        description: t("aiErrorDesc"),
        variant: "destructive",
      });
    } finally {
      setIsAiLoading(false);
    }
  };

  if (isUserLoading || !user) {
    return (
      <div className="flex min-h-[calc(100vh-theme(spacing.14))] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  const displayName = user?.displayName || user.email?.split("@")[0] || "";

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      <div className="container py-8 md:py-10">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 gap-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-extrabold tracking-tight text-slate-900">
              {t.rich("title", {
                span: (chunks) => <span className="text-[#5B45FF]">{chunks}</span>,
              })}
            </h1>
            <p className="text-sm text-slate-500 font-medium mt-0.5">
              {t("greeting", { name: displayName })}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <LocaleSegmentedSwitcher />
            <Button
              onClick={handleReferral}
              variant="outline"
              className="border-indigo-200 text-indigo-700 hover:bg-indigo-50 rounded-full font-bold text-xs h-9 px-4"
            >
              <Gift className="mr-1.5 h-3.5 w-3.5" />
              {t("earnFreeMonths")}
            </Button>

            <Button
              onClick={handleGetAiAdvice}
              disabled={isAiLoading}
              className="rounded-full bg-[#5B45FF] hover:bg-[#4A35E0] text-white font-bold text-xs h-9 px-4 shadow-sm shadow-indigo-500/25"
            >
              {isAiLoading ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="mr-1.5 h-3.5 w-3.5" />
              )}
              {t("aiTips")}
            </Button>

            <Button
              onClick={handleSignOut}
              variant="ghost"
              size="icon"
              className="rounded-full text-slate-500 hover:text-slate-900"
              aria-label={t("signOutAria")}
            >
              <LogOut size={18} />
            </Button>
          </div>
        </div>

        {user.shopId ? (
          <ShopDashboard shopId={user.shopId} />
        ) : (
          <div className="py-12">
            <CreateShopForm onShopCreated={() => {}} />
          </div>
        )}
      </div>
    </div>
  );
}
