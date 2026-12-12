'use client';

import { useEffect, useState, useTransition } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { differenceInDays, isFuture } from 'date-fns';
import {
  AlertCircle,
  CheckCircle,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  Plus,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';
import {
  errorEmitter,
  FirestorePermissionError,
  useAuth,
  useFirestore,
} from '@/firebase';
import type { Shop } from '@/docs/backend-types';
import { cn } from '@/lib/utils';
import { Link } from '@/i18n/routing';
import WhatsAppOnboarding from './whatsapp-onboarding';
import {
  CANONICAL_PLANS,
  formatPlanExpiry,
  getPlanById,
  normalizePlanId,
  type PaidPlanId,
} from '@/lib/plans';

const CORE_ENGINE_URL = process.env.NEXT_PUBLIC_CORE_ENGINE_URL || "";

interface CoreSubscriptionSummary {
  plan: {
    key: string;
    name: string;
    priceInr: number;
    monthlyEntryLimit: number | null;
    maxStaffSeats: number;
  };
  subscription: {
    status: string;
    cancelAtPeriodEnd: boolean;
    currentPeriodEnd: string | null;
  };
  usage: {
    used: number;
    limit: number | null;
    remaining: number | null;
  };
  seats: {
    used: number;
    max: number;
  };
}

interface CoreStaffMember {
  id: string;
  name: string;
  phone: string;
  role: "OWNER" | "MANAGER" | "CASHIER" | "VIEWER";
  status: "ACTIVE" | "INVITED" | "REVOKED";
}

const formSchema = z.object({
  name: z.string().min(2, 'Shop name must be at least 2 characters.'),
  phone: z.string().min(10, 'Please enter a valid phone number.'),
  address: z.string().optional(),
});

interface ShopDetailsProps {
  shop: Shop;
}

interface InlineActivation {
  planId: PaidPlanId;
  planName: string;
  paidTill: string;
  receipt: string;
}

declare global {
  interface Window {
    Razorpay: any;
  }
}

function loadRazorpayScript(): Promise<boolean> {
  if (typeof window !== 'undefined' && window.Razorpay) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]'
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(true));
      existing.addEventListener('error', () => resolve(false));
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export default function ShopDetails({ shop }: ShopDetailsProps) {
  const { toast } = useToast();
  const [isPending, startTransition] = useTransition();
  const [upgradingPlanId, setUpgradingPlanId] = useState<PaidPlanId | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [activation, setActivation] = useState<InlineActivation | null>(null);

  const firestore = useFirestore();
  const auth = useAuth();

  const razorpayKeyId = (process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || '').trim();
  const isGatewayConfigured = razorpayKeyId.length > 0;

  const [subSummary, setSubSummary] = useState<CoreSubscriptionSummary | null>(null);
  const [staffList, setStaffList] = useState<CoreStaffMember[]>([]);
  const [billingBusy, setBillingBusy] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [inviteName, setInviteName] = useState("");
  const [invitePhone, setInvitePhone] = useState("");
  const [inviteRole, setInviteRole] = useState<"CASHIER" | "MANAGER" | "VIEWER">("CASHIER");

  const loadBillingAndStaff = async () => {
    if (!CORE_ENGINE_URL) return;
    try {
      const [subRes, staffRes] = await Promise.all([
        fetch(`${CORE_ENGINE_URL}/api/stores/${encodeURIComponent(shop.id)}/subscription`),
        fetch(`${CORE_ENGINE_URL}/api/stores/${encodeURIComponent(shop.id)}/staff`),
      ]);
      if (subRes.ok) {
        const data = await subRes.json();
        if (data.success && data.plan) {
          setSubSummary(data);
        }
      }
      if (staffRes.ok) {
        const data = await staffRes.json();
        if (data.success && Array.isArray(data.staff)) {
          setStaffList(data.staff);
        }
      }
    } catch {
      // Keep fallback shop.plan display when core-engine is offline
    }
  };

  useEffect(() => {
    loadBillingAndStaff();
  }, [shop.id]);

  const handleCancelSubscription = async () => {
    setBillingBusy(true);
    try {
      const res = await fetch(
        `${CORE_ENGINE_URL}/api/stores/${encodeURIComponent(shop.id)}/subscription/cancel`,
        { method: "POST" }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Cancellation failed");
      toast({
        title: "Cancellation Scheduled",
        description: "Your paid plan stays active until the end of the current billing period.",
      });
      await loadBillingAndStaff();
    } catch (e: any) {
      toast({ title: "Error", description: e?.message || "Could not cancel subscription.", variant: "destructive" });
    } finally {
      setBillingBusy(false);
    }
  };

  const handleExportExcel = async () => {
    if (!CORE_ENGINE_URL) return;
    window.open(
      `${CORE_ENGINE_URL}/api/stores/${encodeURIComponent(shop.id)}/ledger/export`,
      "_blank",
      "noopener,noreferrer"
    );
  };

  const handleInviteStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteName.trim() || !invitePhone.trim()) return;
    setBillingBusy(true);
    try {
      const res = await fetch(
        `${CORE_ENGINE_URL}/api/stores/${encodeURIComponent(shop.id)}/staff/invite`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: inviteName.trim(), phone: invitePhone.trim(), role: inviteRole }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Invite failed");
      toast({ title: "WhatsApp Invite Sent", description: `Invited ${inviteName.trim()} as ${inviteRole}.` });
      setInviteName("");
      setInvitePhone("");
      setShowInvite(false);
      await loadBillingAndStaff();
    } catch (e: any) {
      toast({ title: "Invite Failed", description: e?.message || "Could not invite staff.", variant: "destructive" });
    } finally {
      setBillingBusy(false);
    }
  };

  const handleRevokeStaff = async (staffId: string) => {
    try {
      const res = await fetch(
        `${CORE_ENGINE_URL}/api/stores/${encodeURIComponent(shop.id)}/staff/${encodeURIComponent(staffId)}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        toast({ title: "Staff Access Revoked" });
        await loadBillingAndStaff();
      }
    } catch {
      toast({ title: "Failed to revoke staff", variant: "destructive" });
    }
  };

  const form = useForm({
    resolver: zodResolver(formSchema),
    defaultValues: {
      name: shop.name || '',
      phone: shop.phone || '',
      address: shop.address || '',
    },
  });

  const onSubmit = (values: z.infer<typeof formSchema>) => {
    startTransition(() => {
      const shopRef = doc(firestore, 'shops', shop.id);
      updateDoc(shopRef, { ...values, updated_at: serverTimestamp() })
        .then(() => toast({ title: 'Shop Updated!' }))
        .catch(() => {
          errorEmitter.emit(
            'permission-error',
            new FirestorePermissionError({
              path: shopRef.path,
              operation: 'update',
            })
          );
        });
    });
  };

  const handleUpgrade = async (planId: PaidPlanId) => {
    setCheckoutError(null);

    if (!isGatewayConfigured) {
      setCheckoutError(
        'Checkout disabled: missing NEXT_PUBLIC_RAZORPAY_KEY_ID configuration.'
      );
      return;
    }

    const currentUser = auth?.currentUser;
    if (!currentUser) {
      setCheckoutError('Please sign in again to upgrade your plan.');
      return;
    }

    setUpgradingPlanId(planId);
    try {
      const hasLoaded = await loadRazorpayScript();
      if (!hasLoaded || !window.Razorpay) {
        throw new Error(
          'Could not load Razorpay checkout script. Please check your connection.'
        );
      }

      const idToken = await currentUser.getIdToken();
      const orderRes = await fetch('/api/create-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          shopId: shop.id,
          planId,
        }),
      });

      const orderData = await orderRes.json();
      if (!orderRes.ok) {
        throw new Error(
          orderData.message || orderData.error || 'Failed to create payment order.'
        );
      }

      const targetPlan = getPlanById(planId);
      const options = {
        key: razorpayKeyId,
        amount: orderData.amount,
        currency: orderData.currency || 'INR',
        name: 'DukaanMitra',
        description: `${targetPlan.name} Subscription for ${shop.name}`,
        order_id: orderData.order_id || orderData.id,
        handler: async (response: {
          razorpay_order_id: string;
          razorpay_payment_id: string;
          razorpay_signature: string;
        }) => {
          try {
            const freshToken = await currentUser.getIdToken();
            const verifyRes = await fetch('/api/verify-payment', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${freshToken}`,
              },
              body: JSON.stringify({
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });

            const verifyData = await verifyRes.json();
            if (!verifyRes.ok || !verifyData.success) {
              throw new Error(verifyData.error || 'Payment verification failed.');
            }

            setActivation({
              planId,
              planName: verifyData.planName || targetPlan.name,
              paidTill: verifyData.paid_till,
              receipt:
                verifyData.receipt || orderData.receipt || response.razorpay_order_id,
            });

            toast({
              title: `${targetPlan.name} Activated!`,
              description: `Your subscription is now active until ${formatPlanExpiry(verifyData.paid_till) || '30 days'}.`,
            });
          } catch (verifyErr: any) {
            setCheckoutError(
              verifyErr?.message ||
                'Payment succeeded, but verification failed. Please check again shortly.'
            );
          } finally {
            setUpgradingPlanId(null);
          }
        },
        prefill: {
          name: shop.owner_name || currentUser.displayName || shop.name || '',
          email: currentUser.email || '',
          contact: shop.phone || currentUser.phoneNumber || '',
        },
        notes: {
          shopId: shop.id,
          userId: currentUser.uid,
          planId,
        },
        theme: {
          color: '#4f46e5',
        },
        modal: {
          ondismiss: () => setUpgradingPlanId(null),
        },
      };

      const rzp = new window.Razorpay(options);
      rzp.on('payment.failed', (failure: any) => {
        setCheckoutError(
          failure?.error?.description || 'Payment failed or was cancelled.'
        );
        setUpgradingPlanId(null);
      });
      rzp.open();
    } catch (err: any) {
      setCheckoutError(
        err?.message || 'Could not initiate payment. Please try again.'
      );
      setUpgradingPlanId(null);
    }
  };

  const activePlanId = activation
    ? activation.planId
    : normalizePlanId(subSummary?.plan.key || shop.plan);
  const activePlan = getPlanById(activePlanId);
  const usedEntries = subSummary?.usage.used ?? 0;
  const entryLimit = subSummary?.usage.limit ?? 100;
  const usagePct = entryLimit
    ? Math.min(100, Math.round((usedEntries / entryLimit) * 100))
    : 100;

  const getStatusSummary = () => {
    if (activation?.paidTill) {
      return {
        text: `Active until ${formatPlanExpiry(activation.paidTill) || '30 days'}`,
        isExpired: false,
      };
    }

    if (
      subSummary?.subscription.cancelAtPeriodEnd &&
      subSummary.subscription.currentPeriodEnd
    ) {
      return {
        text: `Cancels on ${new Date(subSummary.subscription.currentPeriodEnd).toLocaleDateString('en-IN')}`,
        isExpired: false,
      };
    }

    if (shop.status === 'active' && shop.paid_till) {
      const paidTillDate = shop.paid_till.toDate
        ? shop.paid_till.toDate()
        : new Date(shop.paid_till);
      return {
        text: `Active until ${formatPlanExpiry(paidTillDate)}`,
        isExpired: !isFuture(paidTillDate),
      };
    }

    if (shop.status === 'trial' && shop.trial_ends_at) {
      const trialEndDate = shop.trial_ends_at.toDate
        ? shop.trial_ends_at.toDate()
        : new Date(shop.trial_ends_at);
      if (!isFuture(trialEndDate)) {
        return { text: 'Trial Expired', isExpired: true };
      }
      const daysLeft = differenceInDays(trialEndDate, new Date());
      return {
        text: `Trial · ${daysLeft} day${daysLeft !== 1 ? 's' : ''} left`,
        isExpired: false,
      };
    }

    if (shop.status === 'locked') {
      return { text: 'Plan Expired', isExpired: true };
    }
    return { text: 'Free Forever', isExpired: false };
  };

  const statusSummary = getStatusSummary();

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <CardTitle>Subscription &amp; Plan Switcher</CardTitle>
            <CardDescription>
              View your current DukaanMitra tier, renewal date, or upgrade instantly via Razorpay.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm" className="rounded-xl">
              <Link href="/pricing">Compare All Plans</Link>
            </Button>
            {CORE_ENGINE_URL && (
              <Button
                size="sm"
                variant="outline"
                className="rounded-xl"
                onClick={handleExportExcel}
              >
                <Download className="h-4 w-4 mr-1.5" /> Export Excel
              </Button>
            )}
            {subSummary &&
              subSummary.plan.key !== 'khata_basic' &&
              !subSummary.subscription.cancelAtPeriodEnd && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={billingBusy}
                  onClick={handleCancelSubscription}
                >
                  Cancel Subscription
                </Button>
              )}
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          {activation && (
            <div
              role="status"
              className="rounded-xl border border-emerald-400/70 bg-emerald-50 p-4 flex items-start gap-3 text-emerald-950"
            >
              <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="text-sm font-semibold">
                  {activation.planName} Activated for {shop.name}
                </p>
                <p className="text-xs text-emerald-800">
                  Payment verified via Razorpay · Active until{' '}
                  {formatPlanExpiry(activation.paidTill) || '30 days'} · Receipt #
                  {activation.receipt}
                </p>
              </div>
            </div>
          )}

          {checkoutError && (
            <div
              role="alert"
              className="rounded-xl border border-red-300 bg-red-50 p-3.5 flex items-start gap-2.5 text-xs text-red-900"
            >
              <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
              <span>{checkoutError}</span>
            </div>
          )}

          {!isGatewayConfigured && (
            <div
              role="alert"
              className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 flex items-start gap-2.5 text-xs text-amber-900"
            >
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                Upgrade checkout is disabled because <code>NEXT_PUBLIC_RAZORPAY_KEY_ID</code> is not configured.
              </span>
            </div>
          )}

          <div className="grid sm:grid-cols-2 gap-4">
            <div className="flex items-center gap-3 p-4 border rounded-lg bg-secondary/30">
              <ShieldCheck className="text-primary h-6 w-6 shrink-0" />
              <div>
                <p className="text-xs text-muted-foreground">Current Plan</p>
                <p className="text-base font-bold">{activePlan.name}</p>
              </div>
            </div>
            <div className="flex items-center gap-3 p-4 border rounded-lg bg-secondary/30">
              <Clock
                className={cn(
                  'h-6 w-6 shrink-0',
                  statusSummary.isExpired ? 'text-destructive' : 'text-primary'
                )}
              />
              <div>
                <p className="text-xs text-muted-foreground">Status &amp; Expiry</p>
                <p
                  className={cn(
                    'text-base font-bold',
                    statusSummary.isExpired && 'text-destructive'
                  )}
                >
                  {statusSummary.text}
                </p>
              </div>
            </div>
          </div>

          <div className="grid md:grid-cols-3 gap-4 pt-2">
            {CANONICAL_PLANS.map((plan) => {
              const isCurrent = activePlanId === plan.id && !statusSummary.isExpired;
              const isBusy = upgradingPlanId === plan.id;

              return (
                <div
                  key={plan.id}
                  className={cn(
                    'rounded-xl border p-4 flex flex-col justify-between gap-4',
                    plan.popular
                      ? 'border-primary bg-primary/5'
                      : 'border-border bg-card'
                  )}
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="font-bold text-sm">{plan.name}</h4>
                      {plan.popular && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/90 text-amber-950 px-2.5 py-0.5 text-[10px] font-bold uppercase">
                          <Sparkles className="w-3 h-3" />
                          Popular
                        </span>
                      )}
                    </div>
                    <div className="flex items-baseline gap-1">
                      <span className="text-2xl font-bold tabular-nums">
                        {plan.priceDisplay}
                      </span>
                      {plan.periodDisplay && (
                        <span className="text-xs text-muted-foreground">
                          {plan.periodDisplay}
                        </span>
                      )}
                    </div>
                    <ul className="space-y-1.5 text-xs text-muted-foreground">
                      {plan.features.map((feat) => (
                        <li key={feat} className="flex items-center gap-2">
                          <CheckCircle2 className="w-3.5 h-3.5 text-primary shrink-0" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {plan.isFree ? (
                    <Button variant="outline" size="sm" disabled className="w-full">
                      {isCurrent ? 'Current Plan' : 'Included'}
                    </Button>
                  ) : isCurrent ? (
                    <Button variant="secondary" size="sm" disabled className="w-full">
                      Active Plan
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant={plan.popular ? 'default' : 'outline'}
                      disabled={isBusy || !isGatewayConfigured}
                      onClick={() => handleUpgrade(plan.id as PaidPlanId)}
                      className="w-full"
                    >
                      {isBusy ? (
                        <>
                          <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                          Processing...
                        </>
                      ) : (
                        `Upgrade · ${plan.priceDisplay}${plan.periodDisplay}`
                      )}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>

          {subSummary && (
            <div className="space-y-1.5 pt-2">
              <div className="flex justify-between text-xs font-medium">
                <span>Monthly Khata Entries</span>
                <span>
                  {entryLimit
                    ? `${usedEntries} / ${entryLimit} used`
                    : `${usedEntries} used (Unlimited)`}
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-secondary overflow-hidden">
                <div
                  className="h-full bg-primary rounded-full"
                  style={{ width: `${usagePct}%` }}
                />
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Users className="h-5 w-5" />
              Staff Access ({subSummary?.seats.used ?? staffList.length} /{' '}
              {subSummary?.seats.max ?? 1} Seats)
            </CardTitle>
            <CardDescription>
              Invite cashiers or managers via WhatsApp without exposing profit margins.
            </CardDescription>
          </div>
          <Button size="sm" onClick={() => setShowInvite((v) => !v)}>
            <Plus className="h-4 w-4 mr-1" /> Invite Staff
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          {showInvite && (
            <form
              onSubmit={handleInviteStaff}
              className="grid grid-cols-1 sm:grid-cols-4 gap-3 p-3 border rounded-lg bg-secondary/20"
            >
              <Input
                placeholder="Staff Name"
                value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
                required
              />
              <Input
                placeholder="+91 98112 33445"
                value={invitePhone}
                onChange={(e) => setInvitePhone(e.target.value)}
                required
              />
              <select
                value={inviteRole}
                onChange={(e) =>
                  setInviteRole(
                    e.target.value as 'CASHIER' | 'MANAGER' | 'VIEWER'
                  )
                }
                className="h-10 rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="CASHIER">Cashier (no margins)</option>
                <option value="MANAGER">Manager</option>
                <option value="VIEWER">Viewer</option>
              </select>
              <Button type="submit" disabled={billingBusy}>
                Send Invite
              </Button>
            </form>
          )}

          {staffList.length > 0 ? (
            <div className="divide-y border rounded-lg">
              {staffList.map((member) => (
                <div
                  key={member.id}
                  className="flex items-center justify-between p-3 text-sm"
                >
                  <div>
                    <p className="font-semibold">{member.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {member.phone} · {member.role}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs px-2 py-0.5 rounded-full bg-secondary font-medium">
                      {member.status}
                    </span>
                    {member.role !== 'OWNER' && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => handleRevokeStaff(member.id)}
                      >
                        Revoke
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              No additional staff members invited yet.
            </p>
          )}
        </CardContent>
      </Card>

      {shop.whatsapp ? (
        <Card>
          <CardHeader>
            <CardTitle>WhatsApp Active</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-3 p-4 border rounded-lg bg-success/10">
              <CheckCircle className="text-success h-6 w-6" />
              <p className="font-bold">{shop.whatsapp}</p>
            </div>
          </CardContent>
        </Card>
      ) : (
        <WhatsAppOnboarding shopId={shop.id} />
      )}

      <Card>
        <CardHeader>
          <CardTitle>Store Information</CardTitle>
        </CardHeader>
        <CardContent>
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Shop Name</FormLabel>
                    <FormControl>
                      <Input {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="phone"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Phone</FormLabel>
                    <FormControl>
                      <Input {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <Button type="submit" disabled={isPending}>
                {isPending ? 'Saving...' : 'Save Changes'}
              </Button>
            </form>
          </Form>
        </CardContent>
      </Card>
    </div>
  );
}
