"use client";

import { useState } from "react";
import { useAuth, useDoc, useFirestore, useMemoFirebase } from "@/firebase";
import { doc } from "firebase/firestore";
import { Loader2, Clock, Users, Receipt, Zap, Home, BrainCircuit, CreditCard } from "lucide-react";
import { useTranslations } from "next-intl";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import ShopDetails from "./shop-details";
import CustomersTab from "./customers-tab";
import LedgerTab from "./ledger-tab";
import type { Shop } from "@/docs/backend-types";
import AnalyticsTab from "./analytics-tab";
import AutomationTab from "./automation-tab";
import InsightsTab from "./insights-tab";
import { startRazorpayCheckout } from "@/lib/razorpay-checkout";
import { useToast } from "@/hooks/use-toast";

interface ShopDashboardProps {
  shopId: string;
}

export default function ShopDashboard({ shopId }: ShopDashboardProps) {
  const t = useTranslations("Dashboard.tabs");
  const firestore = useFirestore();
  const auth = useAuth();
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState("home");
  const [isActivating, setIsActivating] = useState(false);

  const shopRef = useMemoFirebase(() => {
    if (!shopId || !firestore) return null;
    return doc(firestore, "shops", shopId);
  }, [firestore, shopId]);

  const { data: shop, isLoading } = useDoc<Shop>(shopRef);

  if (isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="animate-spin text-primary" />
      </div>
    );
  }

  if (!shop) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("shopNotFound")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">{t("shopNotFoundDesc")}</p>
        </CardContent>
      </Card>
    );
  }

  const handleQuickActivateMitra = async () => {
    setIsActivating(true);
    try {
      await startRazorpayCheckout({
        auth,
        shopId: shop.id,
        shopName: shop.name,
        ownerName: shop.owner_name,
        phone: shop.phone,
        plan: "mitra",
        planLabel: "Mitra Plan",
        onSuccess: () => {
          toast({
            title: "Payment Successful!",
            description: "Mitra Plan has been activated for your shop.",
          });
          window.location.reload();
        },
      });
    } catch (error: any) {
      toast({
        title: "Activation Error",
        description: error.message || "Could not initiate payment. Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsActivating(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Inline Subscription & Unified Store Sync Bar */}
      <section className="rounded-2xl bg-gradient-to-r from-indigo-50/90 via-blue-50/70 to-indigo-50/90 border border-indigo-200/80 px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
        <div className="flex items-center gap-6 flex-wrap">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-full bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <Clock className="w-4 h-4" aria-hidden="true" />
            </span>
            <span className="text-sm font-bold text-slate-900">
              {shop.status === "active"
                ? `${(shop.plan || "mitra").toUpperCase()} Plan Active`
                : "Free Trial · 90 days left"}
            </span>
          </div>
          <span aria-hidden="true" className="hidden sm:block h-4 w-px bg-indigo-200" />
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
            <span className="text-sm font-semibold text-slate-700">
              Unified Store Sync Active
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={handleQuickActivateMitra}
          disabled={isActivating}
          className="px-5 py-2.5 rounded-xl bg-[#5B45FF] hover:bg-[#4A35E0] text-white text-xs font-bold tracking-wide shadow-sm shadow-indigo-500/25 transition-colors whitespace-nowrap inline-flex items-center gap-2"
        >
          {isActivating && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          Activate Mitra Plan · ₹499/mo
        </button>
      </section>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="flex w-full justify-start gap-2 overflow-x-auto h-auto bg-white border border-slate-200/80 p-1.5 rounded-2xl mb-6">
          <TabsTrigger value="home" className="rounded-xl gap-1.5 text-xs font-bold uppercase tracking-wider px-4 py-2.5 whitespace-nowrap" aria-label={t("home")}>
            <Home className="h-3.5 w-3.5" aria-hidden="true" /> {t("home")}
          </TabsTrigger>
          <TabsTrigger value="ledger" className="rounded-xl gap-1.5 text-xs font-bold uppercase tracking-wider px-4 py-2.5 whitespace-nowrap" aria-label={t("ledger")}>
            <Receipt className="h-3.5 w-3.5" aria-hidden="true" /> {t("ledger")}
          </TabsTrigger>
          <TabsTrigger value="customers" className="rounded-xl gap-1.5 text-xs font-bold uppercase tracking-wider px-4 py-2.5 whitespace-nowrap" aria-label={t("customers")}>
            <Users className="h-3.5 w-3.5" aria-hidden="true" /> {t("customers")}
          </TabsTrigger>
          <TabsTrigger value="insights" className="rounded-xl gap-1.5 text-xs font-bold uppercase tracking-wider px-4 py-2.5 whitespace-nowrap" aria-label={t("insights")}>
            <BrainCircuit className="h-3.5 w-3.5" aria-hidden="true" /> {t("insights")}
          </TabsTrigger>
          <TabsTrigger value="automation" className="rounded-xl gap-1.5 text-xs font-bold uppercase tracking-wider px-4 py-2.5 whitespace-nowrap" aria-label={t("automation")}>
            <Zap className="h-3.5 w-3.5" aria-hidden="true" /> {t("automation")}
          </TabsTrigger>
          <TabsTrigger value="details" className="rounded-xl gap-1.5 text-xs font-bold uppercase tracking-wider px-4 py-2.5 whitespace-nowrap" aria-label={t("details")}>
            <CreditCard className="h-3.5 w-3.5" aria-hidden="true" /> {t("details")}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="home">
          <AnalyticsTab shopId={shopId} />
        </TabsContent>
        <TabsContent value="insights">
          <InsightsTab shopId={shopId} />
        </TabsContent>
        <TabsContent value="customers">
          <CustomersTab shopId={shopId} />
        </TabsContent>
        <TabsContent value="ledger">
          <LedgerTab shopId={shopId} />
        </TabsContent>
        <TabsContent value="automation">
          <AutomationTab shopId={shopId} />
        </TabsContent>
        <TabsContent value="details">
          <ShopDetails shop={shop} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
