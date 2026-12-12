"use client";

import { useEffect, useMemo, useState } from "react";
import {
  collection,
  query,
  orderBy,
  limit,
  where,
  sum,
  getAggregateFromServer,
  getCountFromServer,
  Timestamp,
} from "firebase/firestore";
import { Loader2, IndianRupee, Users, Star, TrendingDown, LayoutDashboard, Zap, BadgeCheck } from "lucide-react";
import { format, isToday } from "date-fns";
import { useTranslations } from "next-intl";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { useCollection, useFirestore, useMemoFirebase } from "@/firebase";
import type { LedgerEntry } from "@/docs/backend-types";
import { Badge } from "@/components/ui/badge";

interface AnalyticsTabProps {
  shopId: string;
}

interface CustomerMetrics {
  totalVisits: number;
  vipCount: number;
  atRiskCount: number;
}

const StatCard = ({
  title,
  value,
  icon,
  colorClass,
  subtitle,
}: {
  title: string;
  value: string;
  icon: React.ReactNode;
  colorClass: string;
  subtitle: string;
}) => (
  <Card className="rounded-[2rem] border-none shadow-sm transition-all hover:shadow-md overflow-hidden bg-card">
    <div className={`h-1.5 w-full ${colorClass}`} />
    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
      <CardTitle className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">
        {title}
      </CardTitle>
      <div className={`p-2 rounded-xl ${colorClass}/10`}>{icon}</div>
    </CardHeader>
    <CardContent>
      <div className="text-3xl font-black tracking-tighter whitespace-nowrap">{value}</div>
      <p className="text-[10px] font-bold text-muted-foreground mt-1 flex items-center gap-1">
        {subtitle}
      </p>
    </CardContent>
  </Card>
);

export default function AnalyticsTab({ shopId }: AnalyticsTabProps) {
  const t = useTranslations("Dashboard.analytics");
  const firestore = useFirestore();
  const [customerMetrics, setCustomerMetrics] = useState<CustomerMetrics>({
    totalVisits: 0,
    vipCount: 0,
    atRiskCount: 0,
  });
  const [isLoadingCustomers, setIsLoadingCustomers] = useState<boolean>(true);

  const ledgerQuery = useMemoFirebase(() => {
    if (!shopId || !firestore) return null;
    return query(
      collection(firestore, "shops", shopId, "ledger"),
      orderBy("createdAt", "desc"),
      limit(50)
    );
  }, [firestore, shopId]);

  const { data: ledgerEntries, isLoading: isLoadingLedger } = useCollection<LedgerEntry>(ledgerQuery);

  useEffect(() => {
    if (!shopId || !firestore) {
      setCustomerMetrics({ totalVisits: 0, vipCount: 0, atRiskCount: 0 });
      setIsLoadingCustomers(false);
      return;
    }

    let cancelled = false;
    setIsLoadingCustomers(true);

    const customersRef = collection(firestore, "shops", shopId, "customers");
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const visitsAggregateQuery = getAggregateFromServer(customersRef, {
      totalVisits: sum("visit_count"),
    });
    const vipCountQuery = getCountFromServer(
      query(customersRef, where("visit_count", ">=", 5)),
    );
    const atRiskCountQuery = getCountFromServer(
      query(customersRef, where("last_visit", "<", Timestamp.fromDate(thirtyDaysAgo))),
    );

    Promise.all([visitsAggregateQuery, vipCountQuery, atRiskCountQuery])
      .then(([visitsSnapshot, vipSnapshot, atRiskSnapshot]) => {
        if (cancelled) return;
        setCustomerMetrics({
          totalVisits: Number(visitsSnapshot.data().totalVisits ?? 0),
          vipCount: vipSnapshot.data().count,
          atRiskCount: atRiskSnapshot.data().count,
        });
        setIsLoadingCustomers(false);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error("Failed to fetch customer analytics aggregations:", error);
        setIsLoadingCustomers(false);
      });

    return () => {
      cancelled = true;
    };
  }, [firestore, shopId]);

  const stats = useMemo(() => {
    const entries = ledgerEntries ?? [];

    const todayRevenue = entries
      .filter((entry) => entry.createdAt && isToday(entry.createdAt.toDate()))
      .reduce((acc, entry) => acc + entry.amount, 0);

    const revenueByDay = entries.reduce(
      (acc, entry) => {
        if (entry.createdAt) {
          const dateStr = format(entry.createdAt.toDate(), "MMM d");
          acc[dateStr] = (acc[dateStr] || 0) + entry.amount;
        }
        return acc;
      },
      {} as Record<string, number>
    );

    const chartData = Object.entries(revenueByDay)
      .map(([date, revenue]) => ({ date, revenue }))
      .slice(0, 7)
      .reverse();

    return {
      stats: { todayRevenue, totalVisits: customerMetrics.totalVisits },
      chartData,
      vipCount: customerMetrics.vipCount,
      atRiskCount: customerMetrics.atRiskCount,
    };
  }, [ledgerEntries, customerMetrics]);

  if (isLoadingLedger || isLoadingCustomers) {
    return (
      <div className="flex justify-center items-center p-8">
        <Loader2 className="animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3 mb-2">
        <LayoutDashboard className="text-primary" size={24} />
        <h2 className="text-2xl font-black font-headline uppercase tracking-tighter">
          {t("heading")}
        </h2>
      </div>

      <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
        <StatCard
          title={t("todaySales")}
          value={`₹${stats.stats.todayRevenue.toLocaleString("en-IN")}`}
          icon={<IndianRupee className="h-4 w-4 text-primary" />}
          colorClass="bg-primary"
          subtitle={t("dailyRevenue")}
        />
        <StatCard
          title={t("totalVisits")}
          value={`${stats.stats.totalVisits}`}
          icon={<Users className="h-4 w-4 text-secondary" />}
          colorClass="bg-secondary"
          subtitle={t("storeFootfall")}
        />
        <StatCard
          title={t("vipCustomers")}
          value={`${stats.vipCount}`}
          icon={<Star className="h-4 w-4 text-accent" />}
          colorClass="bg-accent"
          subtitle={t("loyalCustomers")}
        />
        <StatCard
          title={t("atRiskCustomers")}
          value={`${stats.atRiskCount}`}
          icon={<TrendingDown className="h-4 w-4 text-destructive" />}
          colorClass="bg-destructive"
          subtitle={t("riskAlerts")}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2 rounded-[2rem] border-none shadow-sm overflow-hidden bg-card">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-sm font-black uppercase tracking-widest text-muted-foreground">
                  {t("salesTrend")}
                </CardTitle>
                <CardDescription className="text-xs">{t("last7Days")}</CardDescription>
              </div>
              <Badge
                variant="outline"
                className="text-[10px] uppercase font-black tracking-widest border-primary/20 text-primary"
              >
                {t("live")}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="h-[250px] w-full p-4">
            {stats.chartData.length > 0 ? (
              <ResponsiveContainer>
                <LineChart data={stats.chartData}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fontSize: 10, fontWeight: "bold" }} />
                  <YAxis hide />
                  <Tooltip
                    contentStyle={{
                      borderRadius: "1rem",
                      border: "none",
                      boxShadow: "0 10px 15px -3px rgb(0 0 0 / 0.1)",
                    }}
                  />
                  <Line
                    type="monotone"
                    dataKey="revenue"
                    stroke="hsl(var(--primary))"
                    strokeWidth={4}
                    dot={{ r: 6, fill: "hsl(var(--primary))", strokeWidth: 2, stroke: "#fff" }}
                  />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                {t("noChartData")}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="rounded-[2rem] border-none shadow-sm bg-primary/5">
          <CardHeader>
            <CardTitle className="text-sm font-black uppercase tracking-widest text-primary">
              {t("goalsTitle")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex gap-3 p-3 bg-card rounded-2xl border border-primary/10">
              <Zap size={16} className="text-primary shrink-0 mt-1" />
              <div>
                <p className="text-xs font-bold">{t("goal1Title")}</p>
                <p className="text-[10px] text-muted-foreground">{t("goal1Desc")}</p>
              </div>
            </div>
            <div className="flex gap-3 p-3 bg-card rounded-2xl border border-primary/10">
              <BadgeCheck size={16} className="text-secondary shrink-0 mt-1" />
              <div>
                <p className="text-xs font-bold">{t("goal2Title")}</p>
                <p className="text-[10px] text-muted-foreground">{t("goal2Desc")}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
