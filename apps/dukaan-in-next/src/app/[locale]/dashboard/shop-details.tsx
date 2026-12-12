'use client';

import { useState, useTransition } from 'react';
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
  Loader2,
  ShieldCheck,
  Sparkles,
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

  const activePlanId = activation ? activation.planId : normalizePlanId(shop.plan);
  const activePlan = getPlanById(activePlanId);

  const getStatusSummary = () => {
    if (activation?.paidTill) {
      return {
        text: `Active until ${formatPlanExpiry(activation.paidTill) || '30 days'}`,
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
          <Button asChild variant="outline" size="sm" className="rounded-xl">
            <Link href="/pricing">Compare All Plans</Link>
          </Button>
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
