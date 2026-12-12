
'use client';

import { doc } from 'firebase/firestore';
import { useDoc, useFirestore, useMemoFirebase } from '@/firebase';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Loader2, DollarSign, TrendingUp, Users, ArrowUpRight, ArrowDownRight, Minus, CreditCard } from "lucide-react";
import type { GlobalMetrics, MetricTrend } from '@/docs/backend-types';

function renderTrendIndicator(
  trend: MetricTrend | undefined,
  delta: number | null | undefined,
  growthPct: number | null | undefined,
  unit: 'currency' | 'count' | 'percent',
  baselineDate?: string | null
) {
  if (!trend || trend === 'not_measured' || delta === null || delta === undefined) {
    return (
      <span className="flex items-center gap-1 text-muted-foreground">
        <Minus size={14} /> Not yet measured
      </span>
    );
  }

  const sign = delta > 0 ? '+' : '';
  const formattedDelta =
    unit === 'currency'
      ? `${sign}₹${delta.toLocaleString('en-IN')}`
      : unit === 'percent'
        ? `${sign}${delta.toFixed(1)} pp`
        : `${sign}${delta}`;
  const pctSuffix =
    growthPct !== null && growthPct !== undefined && unit !== 'percent'
      ? ` (${sign}${growthPct.toFixed(1)}%)`
      : '';
  const suffix = baselineDate ? ` vs ${baselineDate}` : '';

  if (trend === 'up') {
    return (
      <span className="flex items-center gap-1 text-success">
        <ArrowUpRight size={14} /> {formattedDelta}{pctSuffix}{suffix}
      </span>
    );
  }

  if (trend === 'down') {
    return (
      <span className="flex items-center gap-1 text-destructive">
        <ArrowDownRight size={14} /> {formattedDelta}{pctSuffix}{suffix}
      </span>
    );
  }

  return (
    <span className="flex items-center gap-1 text-muted-foreground">
      <Minus size={14} /> No change{suffix}
    </span>
  );
}

export default function RevenuePage() {
  const firestore = useFirestore();

  const metricsRef = useMemoFirebase(() => {
    return doc(firestore!, "metrics", "global");
  }, [firestore]);

  const { data: metrics, isLoading } = useDoc<GlobalMetrics>(metricsRef);

  if (isLoading) {
    return <div className="flex justify-center py-12"><Loader2 className="animate-spin h-8 w-8 text-primary" /></div>;
  }

  if (!metrics) {
    return (
      <div className="space-y-6">
        <h1 className="text-3xl font-bold">Revenue Dashboard</h1>
        <Card className="bg-muted/50 border-dashed">
          <CardContent className="py-12 text-center">
            <p className="text-muted-foreground">Global metrics have not been aggregated yet. Please run the Metrics Aggregator Flow.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const hasBaselineHistory = (metrics.snapshotCount ?? 0) >= 2;
  const totalShops = metrics.totalShops ?? 0;
  const activeSubscriptions = metrics.activeSubscriptions ?? 0;
  const activeTrials = metrics.activeTrials ?? 0;
  const churnedShops = metrics.churnedShops ?? 0;
  const activeSharePct = totalShops > 0 ? Math.min(100, (activeSubscriptions / totalShops) * 100) : 0;
  const trialSharePct = totalShops > 0 ? Math.min(100, (activeTrials / totalShops) * 100) : 0;
  const churnSharePct = totalShops > 0 ? (churnedShops / totalShops) * 100 : 0;

  const stats: Array<{
    title: string;
    value: string | number;
    description: string;
    icon: JSX.Element;
    trend: MetricTrend | undefined;
    delta: number | null | undefined;
    growthPct: number | null | undefined;
    unit: 'currency' | 'count' | 'percent';
  }> = [
    {
      title: "Monthly Recurring Revenue (MRR)",
      value: `₹${(metrics.mrr ?? 0).toLocaleString('en-IN')}`,
      description: "Verified active subscription value across all shops.",
      icon: <DollarSign className="text-success" />,
      trend: metrics.mrrTrend,
      delta: metrics.mrrDelta,
      growthPct: metrics.mrrGrowthPct,
      unit: 'currency',
    },
    {
      title: "Active Subscriptions",
      value: activeSubscriptions,
      description: "Verified paying businesses currently on the platform.",
      icon: <CreditCard className="text-primary" />,
      trend: metrics.activeSubscriptionsTrend,
      delta: metrics.activeSubscriptionsDelta,
      growthPct: metrics.activeSubscriptionsGrowthPct,
      unit: 'count',
    },
    {
      title: "Conversion Rate",
      value: `${(metrics.trialToPaidConversionRate ?? 0).toFixed(1)}%`,
      description: "Trials successfully converted to verified paid plans.",
      icon: <TrendingUp className="text-accent" />,
      trend: metrics.conversionRateTrend,
      delta: metrics.conversionRateDelta,
      growthPct: null,
      unit: 'percent',
    },
    {
      title: "Total Shops",
      value: totalShops,
      description: "Total registered businesses (Active + Trial + Cancelled).",
      icon: <Users className="text-muted-foreground" />,
      trend: metrics.totalShopsTrend,
      delta: metrics.totalShopsDelta,
      growthPct: metrics.totalShopsGrowthPct,
      unit: 'count',
    }
  ];

  const renderRevenueVelocityCopy = () => {
    if (!hasBaselineHistory || metrics.projected30dMrr === null || metrics.projected30dMrr === undefined) {
      return (
        `Not yet measured — ${metrics.snapshotCount ?? 0} daily snapshot(s) recorded. ` +
        `At least two daily snapshots are required to compute revenue velocity and a 30-day MRR forecast. ` +
        `${metrics.activeTrials} trial shop(s) are currently in the pipeline.`
      );
    }

    const delta = metrics.mrrDelta ?? 0;
    const sign = delta > 0 ? '+' : '';
    const pctText =
      metrics.mrrGrowthPct !== null && metrics.mrrGrowthPct !== undefined
        ? ` (${sign}${metrics.mrrGrowthPct.toFixed(1)}%)`
        : '';

    return (
      `Period MRR change: ${sign}₹${delta.toLocaleString('en-IN')}${pctText} ` +
      `from ${metrics.baselineDate} to ${metrics.latestSnapshotDate}. ` +
      `Deterministic 30-day MRR forecast: ₹${metrics.projected30dMrr.toLocaleString('en-IN')} ` +
      `(${metrics.snapshotCount} daily snapshots). ` +
      `${metrics.activeTrials} trial shop(s) are currently in the pipeline.`
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-end">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Revenue Dashboard</h1>
          <p className="text-muted-foreground">Platform-wide financial health and subscription metrics.</p>
        </div>
        <div className="flex items-center gap-2">
          {metrics.latestSnapshotDate && (
            <Badge variant="secondary" className="font-mono">
              Snapshot {metrics.latestSnapshotDate}
            </Badge>
          )}
          <Badge variant="outline" className="font-mono">Schema v{metrics.version}</Badge>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {stats.map((stat, i) => (
          <Card key={i} className="hover:border-primary/50 transition-all">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">{stat.title}</CardTitle>
              {stat.icon}
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{stat.value}</div>
              <p className="text-xs text-muted-foreground mt-1">
                {stat.description}
              </p>
              <div className="mt-4 flex items-center gap-1 text-xs">
                {renderTrendIndicator(stat.trend, stat.delta, stat.growthPct, stat.unit, metrics.baselineDate)}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Plan Distribution</CardTitle>
            <CardDescription>Breakdown of active vs. trial businesses.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span>Active Subscriptions</span>
                <span className="font-bold">{metrics.activeSubscriptions}</span>
              </div>
              <div className="h-2 w-full bg-secondary rounded-full overflow-hidden">
                <div
                  className="h-full bg-primary"
                  style={{ width: `${activeSharePct}%` }}
                />
              </div>
            </div>
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span>Active Trials</span>
                <span className="font-bold">{activeTrials}</span>
              </div>
              <div className="h-2 w-full bg-secondary rounded-full overflow-hidden">
                <div
                  className="h-full bg-accent"
                  style={{ width: `${trialSharePct}%` }}
                />
              </div>
            </div>
            <div className="space-y-2">
              <div className="flex justify-between text-sm text-muted-foreground">
                <span>Churned/Cancelled</span>
                <span>{churnedShops}</span>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="bg-primary/5 border-primary/20">
          <CardHeader>
            <CardTitle>Chief Architect Insights</CardTitle>
            <CardDescription>Deterministic snapshot-grounded revenue observations.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="p-3 bg-background rounded-lg border text-sm">
              <p className="font-bold text-primary flex items-center gap-2">
                <TrendingUp size={16} /> Revenue Velocity &amp; 30-Day Forecast
              </p>
              <p className="text-muted-foreground mt-1">{renderRevenueVelocityCopy()}</p>
            </div>
            <div className="p-3 bg-background rounded-lg border text-sm">
              <p className="font-bold text-accent flex items-center gap-2">
                <CreditCard size={16} /> Churn Alert
              </p>
              <p className="text-muted-foreground mt-1">
                {totalShops > 0
                  ? `Churned shops represent ${churnSharePct.toFixed(1)}% of total volume. Analyze 'At-Risk' customers in the Grahak AI module.`
                  : "Not yet measured — no registered shops recorded yet."}
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
