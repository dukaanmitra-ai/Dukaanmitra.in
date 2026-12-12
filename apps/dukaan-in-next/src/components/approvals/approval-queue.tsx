'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  Clock,
  Inbox,
  Loader2,
  MessageSquare,
  Package,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { useUser } from '@/firebase';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface ProposalItem {
  id: string;
  business_id: string;
  shop_name?: string;
  actor_id: string;
  action_type: string;
  payload: Record<string, any>;
  status: 'pending_approval' | 'approved' | 'rejected' | 'expired' | string;
  expires_at: string;
  created_at: string;
  resolved_at?: string | null;
  resolved_by?: string | null;
  webhook_status?: 'pending' | 'processed' | 'retry_pending' | 'failed' | string;
  webhook_attempts?: number;
  webhook_last_error?: string | null;
}

interface ApprovalQueueProps {
  mode: 'sap' | 'merchant';
  shopId?: string;
  initialProposals?: ProposalItem[];
  onPendingCountChange?: (count: number) => void;
}

type FilterTab = 'pending_approval' | 'approved' | 'rejected';

function formatCurrency(val: unknown): string {
  const num = Number(val);
  if (!Number.isFinite(num)) return '₹0.00';
  return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function getExpiryInfo(expiresAt: string): { label: string; urgent: boolean; expired: boolean } {
  const ts = Date.parse(expiresAt);
  if (Number.isNaN(ts)) {
    return { label: 'No expiry', urgent: false, expired: false };
  }
  const diffMs = ts - Date.now();
  if (diffMs <= 0) {
    return { label: 'Expired', urgent: true, expired: true };
  }
  const mins = Math.max(1, Math.ceil(diffMs / 60_000));
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    return {
      label: rem > 0 ? `Expires in ${hrs}h ${rem}m` : `Expires in ${hrs}h`,
      urgent: false,
      expired: false,
    };
  }
  return {
    label: `Expires in ${mins} min`,
    urgent: mins <= 20,
    expired: false,
  };
}

function getProposalTitle(p: ProposalItem): string {
  const payload = p.payload || {};
  if (typeof payload.action_title === 'string' && payload.action_title.trim()) {
    return payload.action_title;
  }
  if (p.action_type === 'ledger.debit' || payload.action === 'record_ledger_entry') {
    const typeLabel = payload.entry_type === 'credit' ? 'Credit' : 'Debit';
    return `Record Udhaari ${typeLabel} for ${payload.customer_name || 'Customer'}`;
  }
  if (p.action_type.includes('stock') || p.action_type === 'createPurchaseOrder') {
    const item = payload.item || payload.product_name || 'Inventory Item';
    const delta = payload.delta ?? payload.qtyToOrder;
    return delta !== undefined ? `Adjust Stock for ${item} (${delta})` : `Stock Action: ${item}`;
  }
  if (p.action_type.includes('reminder')) {
    return `Send Soft Udhaar Reminder to ${payload.customer_name || 'Customer'}`;
  }
  return `${p.action_type.replace(/[._]/g, ' ')}`;
}

function getAgentSource(p: ProposalItem): { label: string; icon: 'brain' | 'inventory' | 'bot'; accent: boolean } {
  const agentId = String(p.payload?.agentId || p.actor_id || '').toLowerCase();
  if (agentId.includes('inventory') || p.action_type.includes('stock') || p.action_type === 'createPurchaseOrder') {
    return { label: 'Inventory Agent', icon: 'inventory', accent: false };
  }
  if (agentId.includes('munim') || p.action_type.includes('reminder')) {
    return { label: 'Munim AI', icon: 'bot', accent: false };
  }
  return { label: 'Shared AI Brain', icon: 'brain', accent: true };
}

function getWebhookEventName(p: ProposalItem): string {
  if (p.action_type.includes('stock')) return 'stock.moved';
  if (p.action_type.includes('reminder')) return 'reminder.send';
  if (p.status === 'rejected') return 'proposal.rejected';
  return 'proposal.approved';
}

function getWebhookDisplay(p: ProposalItem): { dotClass: string; text: string } {
  const evt = getWebhookEventName(p);
  if (p.webhook_status === 'processed') {
    return { dotClass: 'bg-emerald-600', text: `n8n: ${evt} delivered` };
  }
  if (p.webhook_status === 'failed') {
    return {
      dotClass: 'bg-red-600',
      text: `n8n: ${evt} failed${p.webhook_last_error ? ` (${p.webhook_last_error})` : ''}`,
    };
  }
  if (p.webhook_status === 'retry_pending') {
    return {
      dotClass: 'bg-amber-500',
      text: `n8n: ${evt} retry pending (attempt ${p.webhook_attempts || 1})`,
    };
  }
  return { dotClass: 'bg-emerald-600', text: `n8n: ${evt} webhook ready` };
}

export default function ApprovalQueue({
  mode,
  shopId,
  initialProposals,
  onPendingCountChange,
}: ApprovalQueueProps) {
  const { user, isUserLoading } = useUser();
  const { toast } = useToast();

  const [proposals, setProposals] = useState<ProposalItem[]>(initialProposals || []);
  const [isLoading, setIsLoading] = useState<boolean>(!initialProposals);
  const [errorState, setErrorState] = useState<{ code?: number; message: string } | null>(null);
  const [activeTab, setActiveTab] = useState<FilterTab>('pending_approval');
  const [selectedShop, setSelectedShop] = useState<string>(shopId || 'all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState<string>('');

  const getToken = useCallback(async (): Promise<string | null> => {
    if (!user || typeof user.getIdToken !== 'function') return null;
    try {
      return await user.getIdToken();
    } catch {
      return null;
    }
  }, [user]);

  const fetchProposals = useCallback(async () => {
    if (initialProposals) return;
    if (isUserLoading) return;
    if (!user) {
      setIsLoading(false);
      setErrorState({ code: 401, message: 'Please sign in to review pending proposals.' });
      return;
    }

    setIsLoading(true);
    setErrorState(null);
    try {
      const token = await getToken();
      if (!token) {
        setErrorState({ code: 401, message: 'Unable to retrieve Firebase session token.' });
        setIsLoading(false);
        return;
      }

      const params = new URLSearchParams({ status: 'all' });
      if (mode === 'merchant' && shopId) {
        params.set('shopId', shopId);
      } else if (mode === 'sap' && selectedShop !== 'all') {
        params.set('shopId', selectedShop);
      }

      const res = await fetch(`/api/v1/ai/proposals?${params.toString()}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
        cache: 'no-store',
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorState({
          code: res.status,
          message: data.error || data.detail || 'Could not load proposals.',
        });
        setProposals([]);
        return;
      }

      const list: ProposalItem[] = Array.isArray(data.proposals) ? data.proposals : [];
      setProposals(list);
    } catch (err) {
      setErrorState({
        message: err instanceof Error ? err.message : 'Network error while fetching proposals.',
      });
    } finally {
      setIsLoading(false);
    }
  }, [getToken, initialProposals, isUserLoading, mode, selectedShop, shopId, user]);

  useEffect(() => {
    void fetchProposals();
  }, [fetchProposals]);

  const pendingCount = useMemo(
    () => proposals.filter((p) => p.status === 'pending_approval').length,
    [proposals]
  );

  useEffect(() => {
    onPendingCountChange?.(pendingCount);
  }, [onPendingCountChange, pendingCount]);

  const shopOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of proposals) {
      if (p.business_id) {
        map.set(p.business_id, p.shop_name || p.business_id);
      }
    }
    return Array.from(map.entries());
  }, [proposals]);

  const visibleProposals = useMemo(() => {
    return proposals.filter((p) => {
      const matchesStatus = p.status === activeTab;
      const matchesShop =
        mode === 'merchant' || selectedShop === 'all' || p.business_id === selectedShop;
      return matchesStatus && matchesShop;
    });
  }, [activeTab, mode, proposals, selectedShop]);

  const handleDecision = async (proposal: ProposalItem, decision: 'approved' | 'rejected') => {
    if (busyId) return;
    setBusyId(proposal.id);

    try {
      const token = await getToken();
      if (!token) {
        toast({
          title: 'Authentication required',
          description: 'Please sign in again to approve or reject proposals.',
          variant: 'destructive',
        });
        return;
      }

      const action = decision === 'approved' ? 'approve' : 'reject';
      const res = await fetch(`/api/v1/ai/proposals/${encodeURIComponent(proposal.id)}/${action}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body:
          decision === 'rejected'
            ? JSON.stringify({ reason: rejectReason.trim() || 'Rejected from web approval queue' })
            : undefined,
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({
          title: decision === 'approved' ? 'Approval failed' : 'Rejection failed',
          description: data.error || data.detail || `Server returned HTTP ${res.status}`,
          variant: 'destructive',
        });
        return;
      }

      setProposals((prev) =>
        prev.map((item) =>
          item.id === proposal.id
            ? {
                ...item,
                status: decision,
                resolved_at: new Date().toISOString(),
                webhook_status: data.webhook_status || 'processed',
              }
            : item
        )
      );
      setRejectingId(null);
      setRejectReason('');

      toast({
        title: decision === 'approved' ? 'Proposal Approved' : 'Proposal Rejected',
        description:
          decision === 'approved'
            ? 'Change committed and signed n8n event queued.'
            : 'Proposal marked rejected and recorded in audit logs.',
      });
    } catch (err) {
      toast({
        title: 'Request failed',
        description: err instanceof Error ? err.message : 'Unexpected network error.',
        variant: 'destructive',
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="w-full max-w-[1040px] space-y-6">
      {/* Header & Controls */}
      <header className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-5 border-b border-border">
        <div className="min-w-0">
          <h1
            className={cn(
              'font-display tracking-tight text-foreground',
              mode === 'sap' ? 'text-2xl sm:text-4xl font-medium' : 'text-xl sm:text-2xl font-bold'
            )}
          >
            Pending Approvals
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Review AI-generated ledger and automation proposals before execution
          </p>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 shrink-0">
          {mode === 'sap' && (
            <select
              aria-label="Filter by shop"
              value={selectedShop}
              onChange={(e) => setSelectedShop(e.target.value)}
              className="h-9 rounded-md border border-border bg-card px-3 pr-8 text-xs font-semibold text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="all">All Pilot Shops</option>
              {shopOptions.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}

          <div
            role="tablist"
            aria-label="Approval status filter"
            className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'pending_approval'}
              onClick={() => setActiveTab('pending_approval')}
              className={cn(
                'px-3 py-1.5 rounded text-xs font-semibold transition-colors',
                activeTab === 'pending_approval'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              Pending ({pendingCount})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'approved'}
              onClick={() => setActiveTab('approved')}
              className={cn(
                'px-3 py-1.5 rounded text-xs font-semibold transition-colors',
                activeTab === 'approved'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              Approved
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'rejected'}
              onClick={() => setActiveTab('rejected')}
              className={cn(
                'px-3 py-1.5 rounded text-xs font-semibold transition-colors',
                activeTab === 'rejected'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              Rejected
            </button>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void fetchProposals()}
            disabled={isLoading}
            className="h-9 px-2.5"
            aria-label="Refresh proposals"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', isLoading && 'animate-spin')} />
          </Button>
        </div>
      </header>

      {/* Loading State */}
      {isLoading && (
        <div className="flex items-center justify-center rounded-lg border border-border bg-card p-10">
          <Loader2 className="h-5 w-5 animate-spin text-primary mr-2" />
          <span className="text-sm text-muted-foreground">Loading approval queue…</span>
        </div>
      )}

      {/* Error / Permission Denied State */}
      {!isLoading && errorState && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-destructive">
                {errorState.code === 403
                  ? 'Permission Denied'
                  : errorState.code === 401
                  ? 'Authentication Required'
                  : 'Failed to Load Proposals'}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">{errorState.message}</p>
            </div>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => void fetchProposals()}>
            Retry
          </Button>
        </div>
      )}

      {/* Empty State */}
      {!isLoading && !errorState && visibleProposals.length === 0 && (
        <div className="rounded-lg border border-border bg-card p-10 text-center">
          <Inbox className="h-7 w-7 text-muted-foreground mx-auto mb-2" />
          <p className="text-base font-semibold text-foreground">No proposals in this view</p>
          <p className="text-sm text-muted-foreground mt-1">
            {mode === 'sap'
              ? 'Switch filter tabs or select another pilot shop to inspect proposals.'
              : 'AI ledger and automation proposals requiring your approval will appear here.'}
          </p>
        </div>
      )}

      {/* Stacked Approval Cards */}
      {!isLoading && !errorState && visibleProposals.length > 0 && (
        <section aria-label="Approval proposals" className="space-y-4">
          {visibleProposals.map((proposal) => {
            const payload = proposal.payload || {};
            const agent = getAgentSource(proposal);
            const expiry = getExpiryInfo(proposal.expires_at);
            const webhook = getWebhookDisplay(proposal);
            const isLedger =
              proposal.action_type === 'ledger.debit' ||
              proposal.action_type === 'ledger.credit' ||
              payload.action === 'record_ledger_entry';
            const isStock =
              proposal.action_type.includes('stock') || proposal.action_type === 'createPurchaseOrder';
            const isBusy = busyId === proposal.id;
            const isRejectOpen = rejectingId === proposal.id;

            const currentBal = Number(payload.current_balance ?? 0);
            const amount = Number(payload.amount ?? 0);
            const newBal =
              payload.new_balance !== undefined
                ? Number(payload.new_balance)
                : payload.entry_type === 'credit'
                ? currentBal - amount
                : currentBal + amount;

            return (
              <article
                key={proposal.id}
                className="rounded-lg border border-border bg-card overflow-hidden transition-all"
              >
                <div className="p-4 sm:p-6">
                  {/* Meta Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-foreground">
                        {proposal.shop_name || proposal.business_id}
                      </span>
                      <span className="text-muted-foreground">•</span>
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold',
                          agent.accent
                            ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
                            : 'bg-muted text-muted-foreground'
                        )}
                      >
                        {agent.icon === 'brain' && <Brain className="h-3 w-3" />}
                        {agent.icon === 'inventory' && <Package className="h-3 w-3" />}
                        {agent.icon === 'bot' && <Bot className="h-3 w-3" />}
                        {agent.label}
                      </span>
                    </div>

                    {proposal.status === 'pending_approval' && (
                      <div
                        className={cn(
                          'flex items-center gap-1.5 font-mono text-xs tabular-nums',
                          expiry.urgent ? 'text-red-600 dark:text-red-400' : 'text-amber-700 dark:text-amber-400'
                        )}
                      >
                        <Clock className="h-3.5 w-3.5 shrink-0" />
                        <span>{expiry.label}</span>
                      </div>
                    )}
                  </div>

                  {/* Proposal Title */}
                  <h3 className="font-display text-lg sm:text-xl font-medium text-foreground mb-4 break-words">
                    {getProposalTitle(proposal)}
                  </h3>

                  {/* Structured Summary Row */}
                  {isLedger ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 rounded-md border border-border bg-muted/30 p-4">
                      <div>
                        <p className="text-xs font-semibold text-muted-foreground mb-1">Amount</p>
                        <p className="font-mono text-sm font-semibold tabular-nums text-foreground">
                          {formatCurrency(amount)}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-muted-foreground mb-1">Current Balance</p>
                        <p className="font-mono text-sm tabular-nums text-muted-foreground">
                          {formatCurrency(currentBal)}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-muted-foreground mb-1">New Balance</p>
                        <p className="font-mono text-sm font-semibold tabular-nums text-foreground">
                          {formatCurrency(newBal)}
                        </p>
                      </div>
                      <div className="md:border-l md:border-border md:pl-4">
                        <p className="text-xs font-semibold text-muted-foreground mb-1">Hinglish Command</p>
                        <p className="text-xs italic text-foreground break-words">
                          &ldquo;{String(payload.notes || payload.command || '').replace(/^AI command:\s*/i, '') || 'Voice/WhatsApp entry'}&rdquo;
                        </p>
                      </div>
                    </div>
                  ) : isStock ? (
                    <div className="flex flex-wrap items-center gap-4 sm:gap-6 rounded-md border border-border bg-muted/30 px-4 py-3">
                      {payload.current_stock !== undefined ? (
                        <>
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-muted-foreground">Current Stock:</span>
                            <span className="font-mono text-sm tabular-nums text-muted-foreground">
                              {payload.current_stock} pcs
                            </span>
                          </div>
                          <ArrowRight className="h-4 w-4 text-muted-foreground" />
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-muted-foreground">New Stock:</span>
                            <span className="font-mono text-sm font-semibold tabular-nums text-foreground">
                              {payload.new_stock} pcs
                            </span>
                          </div>
                        </>
                      ) : (
                        <div className="flex flex-wrap items-center gap-4 text-xs">
                          {payload.qtyToOrder !== undefined && (
                            <span>
                              <strong className="text-muted-foreground">Reorder Qty:</strong>{' '}
                              <span className="font-mono font-semibold">{payload.qtyToOrder}</span>
                            </span>
                          )}
                          {payload.totalCost !== undefined && (
                            <span>
                              <strong className="text-muted-foreground">Estimated Cost:</strong>{' '}
                              <span className="font-mono font-semibold">{formatCurrency(payload.totalCost)}</span>
                            </span>
                          )}
                          {payload.reason && (
                            <span className="text-muted-foreground">{String(payload.reason)}</span>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-4 rounded-md border border-border bg-muted/30 px-4 py-3">
                      {payload.amount !== undefined && (
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-muted-foreground">Due Amount:</span>
                          <span className="font-mono text-sm font-semibold tabular-nums text-foreground">
                            {formatCurrency(payload.amount)}
                          </span>
                        </div>
                      )}
                      {payload.channel && (
                        <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
                          <MessageSquare className="h-4 w-4 text-emerald-600" />
                          <span>via {String(payload.channel)}</span>
                        </div>
                      )}
                      {payload.reason && (
                        <p className="text-xs text-muted-foreground break-words">{String(payload.reason)}</p>
                      )}
                    </div>
                  )}

                  {/* Optional Rejection Reason Drawer */}
                  {isRejectOpen && proposal.status === 'pending_approval' && (
                    <div className="mt-4 flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="Optional reason for rejecting this proposal..."
                        className="flex-1 h-9 rounded-md border border-border bg-background px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-destructive"
                      />
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={isBusy}
                          onClick={() => void handleDecision(proposal, 'rejected')}
                          className="h-9 text-xs"
                        >
                          {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
                          Confirm Reject
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setRejectingId(null);
                            setRejectReason('');
                          }}
                          className="h-9 text-xs"
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Bottom Action Bar */}
                <div className="px-4 sm:px-6 py-3.5 bg-muted/20 border-t border-border flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 font-mono text-xs text-muted-foreground min-w-0">
                    <span className={cn('h-2 w-2 rounded-full shrink-0', webhook.dotClass)} />
                    <span className="truncate">{webhook.text}</span>
                  </div>

                  {proposal.status === 'pending_approval' ? (
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          if (isRejectOpen) {
                            void handleDecision(proposal, 'rejected');
                          } else {
                            setRejectingId(proposal.id);
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-md border border-red-600/80 text-red-700 dark:text-red-400 bg-card hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-semibold transition-colors disabled:opacity-50"
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        disabled={isBusy || expiry.expired}
                        onClick={() => void handleDecision(proposal, 'approved')}
                        className="px-4 py-1.5 rounded-md bg-emerald-600 text-white hover:bg-emerald-700 text-xs font-semibold transition-colors inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        Approve Change
                      </button>
                    </div>
                  ) : proposal.status === 'approved' ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 px-3 py-1 text-xs font-semibold">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Approved &amp; Queued
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300 px-3 py-1 text-xs font-semibold">
                      <XCircle className="h-3.5 w-3.5" />
                      {proposal.status === 'expired' ? 'Expired' : 'Rejected'}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}
