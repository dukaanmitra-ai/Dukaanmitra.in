"use client";

import { useDoc, useFirestore, useMemoFirebase } from "@/firebase";
import { doc } from "firebase/firestore";
import { Loader2, Store, Users, Receipt, Zap, Home, BrainCircuit } from "lucide-react";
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

interface ShopDashboardProps {
  shopId: string;
}

export default function ShopDashboard({ shopId }: ShopDashboardProps) {
  const t = useTranslations("Dashboard.tabs");
  const firestore = useFirestore();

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

  return (
    <Tabs defaultValue="home" className="w-full">
      <TabsList className="grid w-full grid-cols-3 sm:grid-cols-6 h-auto sm:h-16 bg-muted/50 p-1 rounded-2xl mb-8 gap-1">
        <TabsTrigger value="home" className="rounded-xl flex items-center gap-1.5 py-2.5" aria-label={t("home")}>
          <Home className="h-4 w-4 shrink-0" />
          <span className="hidden md:inline text-xs font-semibold">{t("home")}</span>
        </TabsTrigger>
        <TabsTrigger value="insights" className="rounded-xl flex items-center gap-1.5 py-2.5" aria-label={t("insights")}>
          <BrainCircuit className="h-4 w-4 shrink-0" />
          <span className="hidden md:inline text-xs font-semibold">{t("insights")}</span>
        </TabsTrigger>
        <TabsTrigger value="customers" className="rounded-xl flex items-center gap-1.5 py-2.5" aria-label={t("customers")}>
          <Users className="h-4 w-4 shrink-0" />
          <span className="hidden md:inline text-xs font-semibold">{t("customers")}</span>
        </TabsTrigger>
        <TabsTrigger value="ledger" className="rounded-xl flex items-center gap-1.5 py-2.5" aria-label={t("ledger")}>
          <Receipt className="h-4 w-4 shrink-0" />
          <span className="hidden md:inline text-xs font-semibold">{t("ledger")}</span>
        </TabsTrigger>
        <TabsTrigger value="automation" className="rounded-xl flex items-center gap-1.5 py-2.5" aria-label={t("automation")}>
          <Zap className="h-4 w-4 shrink-0" />
          <span className="hidden md:inline text-xs font-semibold">{t("automation")}</span>
        </TabsTrigger>
        <TabsTrigger value="details" className="rounded-xl flex items-center gap-1.5 py-2.5" aria-label={t("details")}>
          <Store className="h-4 w-4 shrink-0" />
          <span className="hidden md:inline text-xs font-semibold">{t("details")}</span>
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
  );
}
