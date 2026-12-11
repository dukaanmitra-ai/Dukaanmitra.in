
"use client";

import { useDoc, useFirestore, useMemoFirebase } from "@/firebase";
import { doc } from "firebase/firestore";
import { Loader2, Store, Users, Receipt, LineChart, Zap, Home, BrainCircuit } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import ShopDetails from "./shop-details";
import CustomersTab from "./customers-tab";
import LedgerTab from "./ledger-tab";
import type { Shop } from '@/docs/backend-types';
import AnalyticsTab from "./analytics-tab";
import AutomationTab from "./automation-tab";
import InsightsTab from "./insights-tab";

interface ShopDashboardProps {
  shopId: string;
}

export default function ShopDashboard({ shopId }: ShopDashboardProps) {
  const firestore = useFirestore();

  const shopRef = useMemoFirebase(() => {
    if (!shopId || !firestore) return null;
    return doc(firestore, "shops", shopId);
  }, [firestore, shopId]);

  const { data: shop, isLoading } = useDoc<Shop>(shopRef);

  if (isLoading) return <div className="flex justify-center py-12"><Loader2 className="animate-spin text-primary" /></div>;
  if (!shop) return <Card><CardHeader><CardTitle>Shop Not Found</CardTitle></CardHeader></Card>;

  return (
    <Tabs defaultValue="home" className="w-full">
      <TabsList className="grid w-full grid-cols-3 sm:grid-cols-6 h-auto min-h-16 bg-muted/50 p-1 rounded-2xl mb-8 gap-1">
        <TabsTrigger
          value="home"
          aria-label="Home"
          className="rounded-xl flex items-center justify-center gap-1.5 py-2.5 px-2 text-xs font-medium"
        >
          <Home className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Home</span>
        </TabsTrigger>
        <TabsTrigger
          value="insights"
          aria-label="Insights"
          className="rounded-xl flex items-center justify-center gap-1.5 py-2.5 px-2 text-xs font-medium"
        >
          <BrainCircuit className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Insights</span>
        </TabsTrigger>
        <TabsTrigger
          value="customers"
          aria-label="Customers"
          className="rounded-xl flex items-center justify-center gap-1.5 py-2.5 px-2 text-xs font-medium"
        >
          <Users className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Customers</span>
        </TabsTrigger>
        <TabsTrigger
          value="ledger"
          aria-label="Ledger"
          className="rounded-xl flex items-center justify-center gap-1.5 py-2.5 px-2 text-xs font-medium"
        >
          <Receipt className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Ledger</span>
        </TabsTrigger>
        <TabsTrigger
          value="automation"
          aria-label="Automation"
          className="rounded-xl flex items-center justify-center gap-1.5 py-2.5 px-2 text-xs font-medium"
        >
          <Zap className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Automation</span>
        </TabsTrigger>
        <TabsTrigger
          value="details"
          aria-label="Shop"
          className="rounded-xl flex items-center justify-center gap-1.5 py-2.5 px-2 text-xs font-medium"
        >
          <Store className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Shop</span>
        </TabsTrigger>
      </TabsList>
      
      <TabsContent value="home"><AnalyticsTab shopId={shopId} /></TabsContent>
      <TabsContent value="insights"><InsightsTab shopId={shopId} /></TabsContent>
      <TabsContent value="customers"><CustomersTab shopId={shopId} /></TabsContent>
      <TabsContent value="ledger"><LedgerTab shopId={shopId} /></TabsContent>
      <TabsContent value="automation"><AutomationTab shopId={shopId} /></TabsContent>
      <TabsContent value="details"><ShopDetails shop={shop} /></TabsContent>
    </Tabs>
  );
}
