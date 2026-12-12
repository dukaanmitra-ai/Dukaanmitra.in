
'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { ShieldCheck, ShieldAlert, History, CheckCircle2, Lock, BadgeCheck, Globe, Clock, Loader2 } from "lucide-react";
import { format } from 'date-fns';
import { Badge } from '@/components/ui/badge';

type IntegrityStatus = 'healthy' | 'uninitialized' | 'compromised';

interface VerificationReport {
  shopId: string;
  shopName: string;
  status: IntegrityStatus;
  rootHash: string | null;
  entryCount: number;
  lastVerifiedAt: string | null;
  verifiedAt: string;
  reason?: string;
}

export default function PublicVerificationPage() {
  const params = useParams();
  const shopId = params?.shopId as string;

  const [report, setReport] = useState<VerificationReport | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    if (!shopId) {
      setIsLoading(false);
      setNotFound(true);
      return;
    }

    let cancelled = false;

    async function fetchVerification() {
      setIsLoading(true);
      setNotFound(false);
      try {
        const res = await fetch(`/api/verify/${encodeURIComponent(shopId)}`, {
          cache: 'no-store',
        });
        if (res.status === 404) {
          if (!cancelled) {
            setReport(null);
            setNotFound(true);
          }
          return;
        }
        if (!res.ok) {
          throw new Error('Verification request failed');
        }
        const data = (await res.json()) as VerificationReport;
        if (!cancelled) {
          setReport(data);
        }
      } catch {
        if (!cancelled) {
          setReport(null);
          setNotFound(true);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    fetchVerification();
    return () => {
      cancelled = true;
    };
  }, [shopId]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="animate-spin text-primary h-12 w-12" />
      </div>
    );
  }

  if (notFound || !report) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-6">
        <Card className="max-w-md w-full border-destructive/50">
          <CardHeader className="text-center">
            <ShieldAlert className="text-destructive h-12 w-12 mx-auto mb-4" />
            <CardTitle>Invalid Verification</CardTitle>
            <CardDescription>We could not find a registered business with ID: {shopId}</CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const isHealthy = report.status === 'healthy';
  const isUninitialized = report.status === 'uninitialized';

  const cardBorderClass = isHealthy
    ? 'border-success/50 shadow-lg shadow-success/10'
    : isUninitialized
      ? 'border-muted-foreground/30 shadow-sm'
      : 'border-destructive/50';

  const iconContainerClass = isHealthy
    ? 'bg-success/10 text-success'
    : isUninitialized
      ? 'bg-muted text-muted-foreground'
      : 'bg-destructive/10 text-destructive';

  const badgeVariant = isHealthy ? 'default' : isUninitialized ? 'secondary' : 'destructive';
  const badgeLabel = isHealthy
    ? 'CRYPTOGRAPHICALLY VERIFIED'
    : isUninitialized
      ? 'Unverified (No Entries)'
      : 'INTEGRITY LOCK';

  const stateLabel = isHealthy
    ? 'Healthy'
    : isUninitialized
      ? 'Unverified (No Entries)'
      : 'Compromised';

  const verifiedDate = report.lastVerifiedAt
    ? new Date(report.lastVerifiedAt)
    : new Date(report.verifiedAt);

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 py-12 px-6">
      <div className="max-w-2xl mx-auto space-y-8">
        <div className="text-center space-y-4">
            <div className="w-16 h-16 bg-primary rounded-3xl flex items-center justify-center text-primary-foreground mx-auto shadow-xl shadow-primary/20 mb-6">
                <ShieldCheck size={32} />
            </div>
            <h1 className="text-3xl font-black font-headline uppercase tracking-tighter">MitraOS Integrity Report</h1>
            <p className="text-muted-foreground italic font-medium">"Deterministic Proof of Financial Sovereignty"</p>
        </div>

        <Card className={`border-2 ${cardBorderClass}`}>
          <CardHeader className="flex flex-row items-center gap-4">
            <div className={`p-3 rounded-2xl ${iconContainerClass}`}>
                {isHealthy ? <BadgeCheck size={32}/> : isUninitialized ? <Clock size={32}/> : <Lock size={32}/>}
            </div>
            <div>
                <CardTitle className="text-2xl font-black uppercase tracking-tight">{report.shopName}</CardTitle>
                <div className="flex items-center gap-2 mt-1">
                    <Badge variant={badgeVariant}>
                        {badgeLabel}
                    </Badge>
                    <span className="text-[10px] font-mono text-muted-foreground uppercase tracking-widest">ID: {report.shopId}</span>
                </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-6 pt-6 border-t border-dashed">
            <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                    <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Ledger State</p>
                    <p className="font-black text-lg flex items-center gap-2">
                        {isHealthy ? (
                          <CheckCircle2 className="text-success h-5 w-5" />
                        ) : isUninitialized ? (
                          <Clock className="text-muted-foreground h-5 w-5" />
                        ) : (
                          <ShieldAlert className="text-destructive h-5 w-5" />
                        )}
                        {stateLabel}
                    </p>
                </div>
                <div className="space-y-1">
                    <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Last Verified</p>
                    <p className="font-black text-lg">
                      {isUninitialized ? 'No entries yet' : format(verifiedDate, "HH:mm, PP")}
                    </p>
                </div>
            </div>

            <div className="p-4 bg-muted/50 rounded-xl space-y-2">
                <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                    <span>Root Hash (SHA-256) • {report.entryCount} {report.entryCount === 1 ? 'Entry' : 'Entries'}</span>
                    <History size={12}/>
                </div>
                <p className="font-mono text-xs break-all leading-relaxed p-3 bg-background rounded-lg border">
                    {report.rootHash || 'NO_ENTRIES_RECORDED'}
                </p>
            </div>

            <div className="flex items-center justify-center gap-6 pt-4 text-[10px] font-black uppercase tracking-[0.2em] text-muted-foreground/50">
                <span className="flex items-center gap-1.5"><Globe size={12}/> Indian Sovereign Infra</span>
                <span className="flex items-center gap-1.5"><Lock size={12}/> End-to-End Encrypted</span>
            </div>
          </CardContent>
        </Card>

        <div className="text-center max-w-sm mx-auto">
            <p className="text-xs text-muted-foreground leading-relaxed">
                This business uses <strong>MitraOS Stage-5 Architecture</strong>. Every ledger entry is cryptographically chained to prevent manual tampering or silent deletion.
            </p>
        </div>
      </div>
    </div>
  );
}
