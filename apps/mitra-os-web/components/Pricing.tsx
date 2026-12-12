import React, { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { onAuthStateChanged, type User } from "firebase/auth";
import { doc, getDoc, onSnapshot } from "firebase/firestore";
import {
  ArrowRight,
  BadgeCheck,
  CheckCircle2,
  Sparkles,
} from "lucide-react";
import { auth, db } from "../firebase";
import {
  RazorpayCheckoutButton,
  type CheckoutActivationResult,
} from "./RazorpayCheckoutButton";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";
import {
  CANONICAL_PLANS,
  formatPlanExpiry,
  getPlanById,
  normalizePlanId,
  type PaidPlanId,
  type PlanId,
} from "../lib/plans";
import { DEFAULT_OG_IMAGE_URL } from "../lib/brandLinks";

interface ActiveStoreSubscription {
  id: string;
  name: string;
  whatsappNumber?: string;
  plan: PlanId;
  status?: string;
  paidTill?: string | null;
}

const Pricing: React.FC = () => {
  const { trackEvent } = useAnalyticsEvent();
  const [searchParams] = useSearchParams();
  const selectedPlanParam = searchParams.get("plan");
  const [user, setUser] = useState<User | null>(auth.currentUser);
  const [store, setStore] = useState<ActiveStoreSubscription | null>(null);
  const [activation, setActivation] = useState<CheckoutActivationResult | null>(
    null
  );

  useEffect(() => {
    const unsubscribeAuth = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      if (!currentUser) {
        setStore(null);
        return;
      }

      try {
        const merchantSnap = await getDoc(doc(db, "merchants", currentUser.uid));
        const storeId = merchantSnap.exists()
          ? (merchantSnap.data()?.storeId as string | undefined)
          : undefined;
        if (!storeId) return;

        const storeRef = doc(db, "stores", storeId);
        onSnapshot(storeRef, (snap) => {
          if (!snap.exists()) return;
          const data = snap.data();
          setStore({
            id: snap.id,
            name: data.name || "Your Dukaan",
            whatsappNumber: data.whatsappNumber,
            plan: normalizePlanId(data.plan),
            status: data.status,
            paidTill: formatPlanExpiry(data.paid_till),
          });
        });
      } catch (err) {
        console.warn("Could not load merchant subscription state:", err);
      }
    });

    return () => unsubscribeAuth();
  }, []);

  const currentPlanId: PlanId | null = activation
    ? activation.planId
    : store
      ? store.plan
      : null;

  const currentPlan = currentPlanId ? getPlanById(currentPlanId) : null;
  const activeExpiryLabel = activation
    ? formatPlanExpiry(activation.paidTill)
    : store?.paidTill || null;

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-[#f9f9ff] text-[#111c2d] py-10 px-6">
      <Helmet>
        <title>
          DukaanMitra Pricing | Free Shop Management App & Affordable AI
          Business OS
        </title>
        <meta
          name="description"
          content="Transparent plans for every Indian dukaan. Start free on Khata Basic or activate Merchant Pro (₹299/mo) and Growth + Supply (₹899/mo) instantly via Razorpay."
        />
        <meta
          name="keywords"
          content="free shop management app, affordable AI Business OS, dukaan ka hisaab kaise rakhe app, Inventory Business software price"
        />
        <link rel="canonical" href="https://dukaanmitra.in/pricing" />
        <meta
          property="og:title"
          content="DukaanMitra Pricing | Free Shop Management App & Affordable AI Business OS"
        />
        <meta
          property="og:description"
          content="Simple and affordable pricing plans for every small business. Start managing your dukaan today with our free shop management app and AI-powered tools."
        />
        <meta property="og:type" content="website" />
        <meta property="og:url" content="https://dukaanmitra.in/pricing" />
        <meta property="og:image" content={DEFAULT_OG_IMAGE_URL} />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:image" content={DEFAULT_OG_IMAGE_URL} />
      </Helmet>

      <div className="max-w-7xl mx-auto space-y-8">
        {/* Signed-in merchant status pill */}
        {store && currentPlan && (
          <div className="flex justify-end">
            <div className="inline-flex items-center gap-2 bg-[#f0f3ff] border border-[#c7c4d8]/70 rounded-full px-4 py-1.5 text-xs font-medium text-[#111c2d]">
              <BadgeCheck className="w-4 h-4 text-[#005338]" />
              <span>
                {store.name} · {currentPlan.name}
              </span>
            </div>
          </div>
        )}

        {/* Verified Activation Confirmation Banner (Approved Stitch Design) */}
        {activation && (
          <section
            aria-label="Activation Confirmation"
            className="w-full bg-[#6ffbbe]/30 border border-[#4edea3]/70 rounded-xl px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
          >
            <div className="flex items-start sm:items-center gap-3.5">
              <div className="w-9 h-9 rounded-full bg-[#006e4b]/15 flex items-center justify-center shrink-0 mt-0.5 sm:mt-0">
                <CheckCircle2 className="w-5 h-5 text-[#005338]" />
              </div>
              <div className="flex flex-col">
                <p className="text-base font-semibold text-[#002113]">
                  {activation.planName} Activated
                  {store?.name ? ` for ${store.name}` : ""}
                </p>
                <p className="text-xs text-[#005236]">
                  Payment verified via Razorpay · Active until{" "}
                  {formatPlanExpiry(activation.paidTill) || "30 days"} · Receipt #
                  {activation.receipt}
                </p>
              </div>
            </div>
            <Link
              to="/dashboard"
              className="inline-flex items-center justify-center gap-1.5 bg-white text-[#005338] hover:bg-[#f0f3ff] border border-[#4edea3]/70 text-sm font-medium px-4 py-2 rounded-lg shrink-0 transition-all active:scale-95"
            >
              <span>Open Dashboard</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </section>
        )}

        {/* Pricing Header */}
        <section className="text-center max-w-2xl mx-auto space-y-2 pt-2">
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-[#111c2d]">
            Simple Pricing
          </h1>
          <p className="text-base text-[#464555]">
            Transparent plans for every Indian dukaan. Instant activation after
            payment.
          </p>
          {selectedPlanParam && !activation && (
            <div className="inline-flex items-center gap-1.5 mt-2 rounded-full bg-[#e2dfff] text-[#3525cd] px-3.5 py-1 text-xs font-semibold">
              <Sparkles className="w-3.5 h-3.5" />
              <span>
                Ready to activate {getPlanById(normalizePlanId(selectedPlanParam)).name}
              </span>
            </div>
          )}
        </section>

        {/* Three-Column Canonical Plan Grid */}
        <section
          aria-label="Pricing Plans"
          className="grid grid-cols-1 md:grid-cols-3 gap-6 items-stretch"
        >
          {CANONICAL_PLANS.map((plan) => {
            const isPopular = Boolean(plan.popular);
            const isDark = plan.id === "growth_supply";
            const isCurrent = Boolean(user && currentPlanId === plan.id);
            const isSelectedFromRedirect = selectedPlanParam === plan.id;

            const cardClasses = isPopular
              ? "bg-[#4f46e5] text-white shadow-md"
              : isDark
                ? "bg-[#263143] text-[#ecf1ff] shadow-sm"
                : "bg-[#f0f3ff] border border-[#c7c4d8]/60 text-[#111c2d] shadow-sm";

            const iconClasses = isPopular
              ? "text-[#6ffbbe]"
              : isDark
                ? "text-[#c3c0ff]"
                : "text-[#3525cd]";

            const featureTextClasses = isPopular
              ? "text-white"
              : isDark
                ? "text-[#ecf1ff]"
                : "text-[#464555]";

            const ctaClasses = isPopular
              ? "w-full h-11 rounded-lg bg-white text-[#3525cd] hover:bg-[#f0f3ff] font-medium text-sm transition-all active:scale-95 disabled:opacity-60"
              : isDark
                ? "w-full h-11 rounded-lg bg-[#4f46e5] text-white hover:bg-[#3525cd] font-medium text-sm transition-all active:scale-95 disabled:opacity-60"
                : "w-full h-11 rounded-lg border border-[#c7c4d8] bg-white text-[#111c2d] hover:bg-[#e7eeff] font-medium text-sm inline-flex items-center justify-center transition-all active:scale-95";

            return (
              <article
                key={plan.id}
                className={`rounded-xl p-6 flex flex-col justify-between transition-all ${cardClasses} ${
                  isSelectedFromRedirect ? "ring-2 ring-[#fea619] ring-offset-2" : ""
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
                            ? "text-[#dad7ff]"
                            : isDark
                              ? "text-[#d8e3fb]"
                              : "text-[#464555]"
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
                        <CheckCircle2
                          className={`w-5 h-5 shrink-0 ${iconClasses}`}
                        />
                        <span>{feature}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div>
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
                      <Link
                        to="/login?plan=khata_basic"
                        onClick={() =>
                          trackEvent("plan_selected", {
                            plan_id: plan.id,
                            plan_name: plan.name,
                            source: "pricing_page",
                          })
                        }
                        className={ctaClasses}
                      >
                        {plan.ctaLabel}
                      </Link>
                    )
                  ) : isCurrent && activeExpiryLabel ? (
                    <Link
                      to="/dashboard"
                      className={`${ctaClasses} inline-flex items-center justify-center`}
                    >
                      Active · Renews {activeExpiryLabel}
                    </Link>
                  ) : (
                    <RazorpayCheckoutButton
                      planId={plan.id as PaidPlanId}
                      storeId={store?.id}
                      storeName={store?.name}
                      contactPhone={store?.whatsappNumber}
                      label={plan.ctaLabel}
                      sourceRoute="/pricing"
                      className={ctaClasses}
                      onActivated={(result) => setActivation(result)}
                    />
                  )}
                </div>
              </article>
            );
          })}
        </section>

        {/* Footer Note */}
        <footer className="text-center pb-4">
          <p className="text-sm text-[#464555]">
            All plans include free onboarding, instant activation, and 24/7
            WhatsApp support.
          </p>
        </footer>
      </div>
    </div>
  );
};

export default Pricing;
