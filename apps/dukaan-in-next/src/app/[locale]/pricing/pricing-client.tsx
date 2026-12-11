'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { doc } from 'firebase/firestore';
import {
  AlertCircle,
  ArrowRight,
  BadgeCheck,
  CheckCircle2,
  Loader2,
  Sparkles,
} from 'lucide-react';
import { useAuth, useDoc, useFirestore, useMemoFirebase, useUser } from '@/firebase';
import type { Shop } from '@/docs/backend-types';
import {
  CANONICAL_PLANS,
  formatPlanExpiry,
  getPlanById,
  normalizePlanId,
  type PaidPlanId,
  type PlanId,
} from '@/lib/plans';

interface ActivationBannerState {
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

export default function PricingClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const selectedPlanParam = searchParams.get('plan');

  const { user } = useUser();
  const auth = useAuth();
  const firestore = useFirestore();

  const shopRef = useMemoFirebase(() => {
    if (!user?.shopId || !firestore) return null;
    return doc(firestore, 'shops', user.shopId);
  }, [firestore, user?.shopId]);

  const { data: shop } = useDoc<Shop>(shopRef);

  const [activatingPlanId, setActivatingPlanId] = useState<PaidPlanId | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activation, setActivation] = useState<ActivationBannerState | null>(null);

  const razorpayKeyId = (process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || '').trim();
  const isGatewayConfigured = razorpayKeyId.length > 0;

  const currentPlanId: PlanId | null = activation
    ? activation.planId
    : shop
      ? normalizePlanId(shop.plan)
      : null;
  const currentPlan = currentPlanId ? getPlanById(currentPlanId) : null;
  const activeExpiryLabel = activation
    ? formatPlanExpiry(activation.paidTill)
    : shop?.status === 'active'
      ? formatPlanExpiry(shop.paid_till)
      : null;

  const handleCheckout = async (planId: PaidPlanId) => {
    setErrorMsg(null);

    if (!user || !auth?.currentUser) {
      router.push(
        `/login?plan=${encodeURIComponent(planId)}&redirect=${encodeURIComponent(`/pricing?plan=${planId}`)}`
      );
      return;
    }

    if (!shop?.id) {
      router.push(`/dashboard?plan=${encodeURIComponent(planId)}`);
      return;
    }

    if (!isGatewayConfigured) {
      setErrorMsg(
        'Razorpay checkout is unavailable: missing NEXT_PUBLIC_RAZORPAY_KEY_ID configuration.'
      );
      return;
    }

    setActivatingPlanId(planId);
    try {
      const hasLoaded = await loadRazorpayScript();
      if (!hasLoaded || !window.Razorpay) {
        throw new Error('Could not load Razorpay checkout. Please check your connection.');
      }

      const idToken = await auth.currentUser.getIdToken();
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
        throw new Error(orderData.message || orderData.error || 'Failed to create payment order.');
      }

      const plan = getPlanById(planId);
      const options = {
        key: razorpayKeyId,
        amount: orderData.amount,
        currency: orderData.currency || 'INR',
        name: 'DukaanMitra',
        description: `${plan.name} Subscription for ${shop.name}`,
        order_id: orderData.order_id || orderData.id,
        handler: async (response: {
          razorpay_order_id: string;
          razorpay_payment_id: string;
          razorpay_signature: string;
        }) => {
          try {
            const freshToken = await auth.currentUser?.getIdToken();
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
              planName: verifyData.planName || plan.name,
              paidTill: verifyData.paid_till,
              receipt: verifyData.receipt || orderData.receipt || response.razorpay_order_id,
            });
          } catch (verifyErr: any) {
            setErrorMsg(
              verifyErr?.message ||
                'Payment received, but verification failed. Please check your dashboard.'
            );
          } finally {
            setActivatingPlanId(null);
          }
        },
        prefill: {
          name: shop.owner_name || auth.currentUser.displayName || shop.name || '',
          email: auth.currentUser.email || '',
          contact: shop.phone || auth.currentUser.phoneNumber || '',
        },
        notes: {
          shopId: shop.id,
          userId: auth.currentUser.uid,
          planId,
        },
        theme: {
          color: '#4f46e5',
        },
        modal: {
          ondismiss: () => setActivatingPlanId(null),
        },
      };

      const rzp = new window.Razorpay(options);
      rzp.on('payment.failed', (failure: any) => {
        setErrorMsg(
          failure?.error?.description || 'Payment failed or was cancelled.'
        );
        setActivatingPlanId(null);
      });
      rzp.open();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not initiate payment. Please try again.');
      setActivatingPlanId(null);
    }
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-[#f9f9ff] text-[#111c2d] py-12 px-6">
      <div className="max-w-7xl mx-auto space-y-8">
        {shop && currentPlan && (
          <div className="flex justify-end">
            <div className="inline-flex items-center gap-2 bg-[#f0f3ff] border border-[#c7c4d8]/70 rounded-full px-4 py-1.5 text-xs font-medium text-[#111c2d]">
              <BadgeCheck className="w-4 h-4 text-[#005338]" />
              <span>
                {shop.name} · {currentPlan.name}
              </span>
            </div>
          </div>
        )}

        {activation && (
          <section
            aria-label="Activation Confirmation"
            className="w-full bg-[#6ffbbe]/30 border border-[#4edea3]/70 rounded-xl px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
          >
            <div className="flex items-start sm:items-center gap-3.5">
              <div className="w-9 h-9 rounded-full bg-[#006e4b]/15 flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-5 h-5 text-[#005338]" />
              </div>
              <div className="flex flex-col">
                <p className="text-base font-semibold text-[#002113]">
                  {activation.planName} Activated
                  {shop?.name ? ` for ${shop.name}` : ''}
                </p>
                <p className="text-xs text-[#005236]">
                  Payment verified via Razorpay · Active until{' '}
                  {formatPlanExpiry(activation.paidTill) || '30 days'} · Receipt #
                  {activation.receipt}
                </p>
              </div>
            </div>
            <Link
              href="/dashboard"
              className="inline-flex items-center justify-center gap-1.5 bg-white text-[#005338] hover:bg-[#f0f3ff] border border-[#4edea3]/70 text-sm font-medium px-4 py-2 rounded-lg shrink-0 transition-all"
            >
              <span>Open Dashboard</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </section>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
            <span>{errorMsg}</span>
          </div>
        )}

        <section className="text-center max-w-2xl mx-auto space-y-2">
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-[#111c2d]">
            Simple Pricing
          </h1>
          <p className="text-base text-[#464555]">
            Transparent plans for every Indian dukaan. Instant activation after payment.
          </p>
          {selectedPlanParam && !activation && (
            <div className="inline-flex items-center gap-1.5 mt-2 rounded-full bg-[#e2dfff] text-[#3525cd] px-3.5 py-1 text-xs font-semibold">
              <Sparkles className="w-3.5 h-3.5" />
              <span>
                Selected plan: {getPlanById(normalizePlanId(selectedPlanParam)).name}
              </span>
            </div>
          )}
        </section>

        <section
          aria-label="Pricing Plans"
          className="grid grid-cols-1 md:grid-cols-3 gap-6 items-stretch"
        >
          {CANONICAL_PLANS.map((plan) => {
            const isPopular = Boolean(plan.popular);
            const isDark = plan.id === 'growth_supply';
            const isCurrent = Boolean(user && currentPlanId === plan.id);
            const isBusy = activatingPlanId === plan.id;

            const cardClasses = isPopular
              ? 'bg-[#4f46e5] text-white shadow-md'
              : isDark
                ? 'bg-[#263143] text-[#ecf1ff] shadow-sm'
                : 'bg-[#f0f3ff] border border-[#c7c4d8]/60 text-[#111c2d] shadow-sm';

            const iconClasses = isPopular
              ? 'text-[#6ffbbe]'
              : isDark
                ? 'text-[#c3c0ff]'
                : 'text-[#3525cd]';

            const featureTextClasses = isPopular
              ? 'text-white'
              : isDark
                ? 'text-[#ecf1ff]'
                : 'text-[#464555]';

            const ctaClasses = isPopular
              ? 'w-full h-11 rounded-lg bg-white text-[#3525cd] hover:bg-[#f0f3ff] font-medium text-sm transition-all disabled:opacity-60 inline-flex items-center justify-center'
              : isDark
                ? 'w-full h-11 rounded-lg bg-[#4f46e5] text-white hover:bg-[#3525cd] font-medium text-sm transition-all disabled:opacity-60 inline-flex items-center justify-center'
                : 'w-full h-11 rounded-lg border border-[#c7c4d8] bg-white text-[#111c2d] hover:bg-[#e7eeff] font-medium text-sm inline-flex items-center justify-center transition-all';

            return (
              <article
                key={plan.id}
                className={`rounded-xl p-6 flex flex-col justify-between transition-all ${cardClasses} ${
                  selectedPlanParam === plan.id
                    ? 'ring-2 ring-[#fea619] ring-offset-2'
                    : ''
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-4">
                    <h2 className="text-lg font-semibold">{plan.name}</h2>
                    {isPopular && (
                      <span className="bg-[#fea619] text-[#2a1700] text-xs font-semibold px-3 py-1 rounded-full">
                        Popular
                      </span>
                    )}
                  </div>

                  <div className="mb-6 flex items-baseline gap-1.5">
                    <span className="text-4xl font-bold tracking-tight tabular-nums">
                      {plan.priceDisplay}
                    </span>
                    {plan.periodDisplay && (
                      <span
                        className={`text-base ${
                          isPopular
                            ? 'text-[#dad7ff]'
                            : isDark
                              ? 'text-[#d8e3fb]'
                              : 'text-[#464555]'
                        }`}
                      >
                        {plan.periodDisplay}
                      </span>
                    )}
                  </div>

                  <ul className="space-y-3.5 mb-8">
                    {plan.features.map((feature) => (
                      <li
                        key={feature}
                        className={`flex items-center gap-3 text-sm ${featureTextClasses}`}
                      >
                        <CheckCircle2 className={`w-5 h-5 shrink-0 ${iconClasses}`} />
                        <span>{feature}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="space-y-2">
                  {plan.isFree ? (
                    isCurrent ? (
                      <button
                        type="button"
                        disabled
                        className="w-full h-11 rounded-lg border border-[#c7c4d8] bg-white text-[#464555] font-medium text-sm cursor-default"
                      >
                        Current Plan
                      </button>
                    ) : (
                      <Link href="/login?plan=khata_basic" className={ctaClasses}>
                        {plan.ctaLabel}
                      </Link>
                    )
                  ) : isCurrent && activeExpiryLabel ? (
                    <Link href="/dashboard" className={ctaClasses}>
                      Active · Renews {activeExpiryLabel}
                    </Link>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={
                          isBusy || (Boolean(user) && !isGatewayConfigured)
                        }
                        onClick={() => handleCheckout(plan.id as PaidPlanId)}
                        className={ctaClasses}
                      >
                        {isBusy ? (
                          <span className="inline-flex items-center gap-2">
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Processing...</span>
                          </span>
                        ) : (
                          plan.ctaLabel
                        )}
                      </button>
                      {!isGatewayConfigured && (
                        <p className="text-xs text-amber-200 bg-black/25 rounded-lg px-2.5 py-1.5">
                          Checkout unavailable: missing NEXT_PUBLIC_RAZORPAY_KEY_ID.
                        </p>
                      )}
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </section>

        <footer className="text-center pb-2">
          <p className="text-sm text-[#464555]">
            All plans include free onboarding, instant activation, and 24/7 WhatsApp support.
          </p>
        </footer>
      </div>
    </div>
  );
}
