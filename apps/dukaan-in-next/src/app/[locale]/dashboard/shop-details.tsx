
"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useEffect, useState, useTransition } from "react";
import { doc, serverTimestamp, updateDoc } from "firebase/firestore";
import { format, differenceInDays, isFuture } from "date-fns";
import { ShieldCheck, Clock, CheckCircle, Loader2, Sparkles, Download, Users, Plus } from 'lucide-react';

import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { useAuth, useFirestore, FirestorePermissionError, errorEmitter } from "@/firebase";
import type { Shop } from '@/docs/backend-types';
import { startRazorpayCheckout, type CheckoutPlanId } from '@/lib/razorpay-checkout';
import { Link } from '@/i18n/routing';
import WhatsAppOnboarding from './whatsapp-onboarding';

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
  name: z.string().min(2, "Shop name must be at least 2 characters."),
  phone: z.string().min(10, "Please enter a valid phone number."),
  address: z.string().optional(),
});

interface ShopDetailsProps {
  shop: Shop;
}

export default function ShopDetails({ shop }: ShopDetailsProps) {
  const { toast } = useToast();
  const [isPending, startTransition] = useTransition();
  const [activatingPlan, setActivatingPlan] = useState<CheckoutPlanId | null>(null);
  const firestore = useFirestore();
  const auth = useAuth();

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

  const handleUpgrade = async (planKey: "merchant_pro" | "growth_supply") => {
    setBillingBusy(true);
    try {
      const res = await fetch(
        `${CORE_ENGINE_URL}/api/stores/${encodeURIComponent(shop.id)}/subscription/checkout`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ planKey }),
        }
      );
      const checkout = await res.json();
      if (!res.ok) throw new Error(checkout.error || "Failed to initiate upgrade");

      if (typeof window !== "undefined" && (window as any).Razorpay && checkout.subscription_id) {
        const rzp = new (window as any).Razorpay({
          key: checkout.key_id,
          subscription_id: checkout.subscription_id,
          name: "DukaanMitra",
          description: `${checkout.planName} Subscription`,
          handler: async (response: any) => {
            const verifyRes = await fetch(
              `${CORE_ENGINE_URL}/api/stores/${encodeURIComponent(shop.id)}/subscription/verify`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  planKey,
                  razorpay_subscription_id: response.razorpay_subscription_id,
                  razorpay_payment_id: response.razorpay_payment_id,
                  razorpay_signature: response.razorpay_signature,
                }),
              }
            );
            if (verifyRes.ok) {
              toast({ title: `Upgraded to ${checkout.planName}!` });
              await loadBillingAndStaff();
            }
          },
        });
        rzp.open();
      } else {
        toast({ title: "Checkout Created", description: `Subscription ${checkout.subscription_id} ready.` });
        await loadBillingAndStaff();
      }
    } catch (e: any) {
      toast({ title: "Upgrade Failed", description: e?.message || "Please try again.", variant: "destructive" });
    } finally {
      setBillingBusy(false);
    }
  };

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
      name: shop.name || "",
      phone: shop.phone || "",
      address: shop.address || "",
    },
  });

  const onSubmit = (values: any) => {
    startTransition(() => {
      const shopRef = doc(firestore, "shops", shop.id);
      updateDoc(shopRef, { ...values, updated_at: serverTimestamp() })
        .then(() => toast({ title: "Shop Updated!" }))
        .catch(() => {
            errorEmitter.emit('permission-error', new FirestorePermissionError({ path: shopRef.path, operation: 'update' }));
        });
    });
  };

  const handleActivatePlan = async (planId: CheckoutPlanId, planLabel: string) => {
    setActivatingPlan(planId);
    try {
      await startRazorpayCheckout({
        auth,
        shopId: shop.id,
        shopName: shop.name,
        ownerName: shop.owner_name,
        phone: shop.phone,
        planId,
        planLabel,
        onSuccess: () => {
          toast({
            title: "Payment Successful!",
            description: `${planLabel} has been activated. Refreshing...`,
          });
          window.location.reload();
        },
      });
    } catch (error: any) {
      toast({
        title: "Activation Error",
        description: error.message || "Could not initiate payment. Please try again.",
        variant: "destructive",
      });
    } finally {
      setActivatingPlan(null);
    }
  };

  const getSubscriptionSummary = () => {
    if (subSummary?.subscription.cancelAtPeriodEnd && subSummary.subscription.currentPeriodEnd) {
      return `Cancels on ${new Date(subSummary.subscription.currentPeriodEnd).toLocaleDateString("en-IN")}`;
    }
    if (subSummary?.plan.priceInr) {
      return `₹${subSummary.plan.priceInr}/mo · ${subSummary.subscription.status}`;
    }
    if (shop.status === "active" && shop.paid_till) {
      const paidTillDate = shop.paid_till.toDate ? shop.paid_till.toDate() : new Date(shop.paid_till);
      return `Active until ${format(paidTillDate, "PPP")}`;
    }
    if (shop.status === "trial" && shop.trial_ends_at) {
      const trialEndDate = shop.trial_ends_at.toDate ? shop.trial_ends_at.toDate() : new Date(shop.trial_ends_at);
      if (!isFuture(trialEndDate)) return "Trial Expired";
      const daysLeft = differenceInDays(trialEndDate, new Date());
      return `Free Trial · ${daysLeft} day${daysLeft !== 1 ? "s" : ""} left`;
    }
    if (shop.status === "locked") {
      return "Plan Expired";
    }
    return "Free Forever · Max 100 entries/mo";
  };

  const activePlanName = subSummary?.plan.name || `${shop.plan || "free"} Plan`;
  const usedEntries = subSummary?.usage.used ?? 0;
  const entryLimit = subSummary?.usage.limit ?? 100;
  const usagePct = entryLimit ? Math.min(100, Math.round((usedEntries / entryLimit) * 100)) : 100;

  return (
    <div className="space-y-6">
        <Card className="rounded-2xl border-slate-200/80 shadow-sm">
            <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                    <CardTitle>Subscription &amp; Quota</CardTitle>
                    <CardDescription>Synced with DukaanMitra Core Engine &amp; Razorpay Subscriptions.</CardDescription>
                </div>
                <div className="flex items-center gap-2">
                    <Button asChild variant="outline" size="sm" className="rounded-xl">
                        <Link href="/pricing">Compare All Plans</Link>
                    </Button>
                    {CORE_ENGINE_URL && (
                        <Button size="sm" variant="outline" className="rounded-xl" onClick={handleExportExcel}>
                            <Download className="h-4 w-4 mr-1.5" /> Export Excel
                        </Button>
                    )}
                    {subSummary && subSummary.plan.key !== "khata_basic" && !subSummary.subscription.cancelAtPeriodEnd && (
                        <Button size="sm" variant="ghost" disabled={billingBusy} onClick={handleCancelSubscription}>
                            Cancel Subscription
                        </Button>
                    )}
                </div>
            </CardHeader>
            <CardContent className="space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                    <div className="flex items-center gap-3 p-4 border rounded-xl bg-secondary/30">
                        <ShieldCheck className="text-primary h-6 w-6 shrink-0" />
                        <div>
                            <p className="text-xs text-muted-foreground">Current Plan</p>
                            <p className="text-sm font-bold uppercase">{activePlanName}</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-3 p-4 border rounded-xl bg-secondary/30">
                        <Clock className="text-primary h-6 w-6 shrink-0" />
                        <div>
                            <p className="text-xs text-muted-foreground">Status</p>
                            <p className="text-sm font-bold">{getSubscriptionSummary()}</p>
                        </div>
                    </div>
                </div>

                <div className="rounded-2xl bg-gradient-to-r from-indigo-50/90 via-blue-50/70 to-indigo-50/90 border border-indigo-200/80 p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div className="space-y-1">
                        <p className="text-sm font-bold text-slate-900 flex items-center gap-2">
                            <Sparkles className="h-4 w-4 text-[#5B45FF]" />
                            Upgrade to unlock Auto Payment Reminders &amp; Loyalty Alerts
                        </p>
                        <p className="text-xs text-slate-600">
                            Secure UPI, Card &amp; Netbanking checkout powered by Razorpay.
                        </p>
                    </div>
                    <div className="flex flex-wrap gap-2.5 shrink-0">
                        {CORE_ENGINE_URL && (!subSummary || subSummary.plan.key === "khata_basic") && (
                            <Button
                                size="sm"
                                disabled={billingBusy}
                                onClick={() => handleUpgrade("merchant_pro")}
                                className="rounded-xl bg-[#5B45FF] hover:bg-[#4A35E0] text-white font-bold text-xs px-5"
                            >
                                Upgrade to Merchant Pro · ₹299/mo
                            </Button>
                        )}
                        <Button
                            onClick={() => handleActivatePlan("merchant-pro", "Merchant Pro")}
                            disabled={activatingPlan !== null}
                            variant={CORE_ENGINE_URL ? "outline" : "default"}
                            className={CORE_ENGINE_URL
                                ? "rounded-xl border-indigo-300 text-indigo-700 hover:bg-indigo-100/60 font-bold text-xs px-4"
                                : "rounded-xl bg-[#5B45FF] hover:bg-[#4A35E0] text-white font-bold text-xs px-5"}
                        >
                            {activatingPlan === "merchant-pro" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                            {activatingPlan === "merchant-pro" ? "Opening Checkout..." : "Activate Merchant Pro · ₹299/mo"}
                        </Button>
                        <Button
                            variant="outline"
                            onClick={() => handleActivatePlan("growth-supply", "Growth + Supply")}
                            disabled={activatingPlan !== null}
                            className="rounded-xl border-indigo-300 text-indigo-700 hover:bg-indigo-100/60 font-bold text-xs px-4"
                        >
                            {activatingPlan === "growth-supply" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                            {activatingPlan === "growth-supply" ? "Opening Checkout..." : "Go Growth + Supply · ₹899/mo"}
                        </Button>
                    </div>
                </div>

                {subSummary && (
                    <div className="space-y-1.5">
                        <div className="flex justify-between text-xs font-medium">
                            <span>Monthly Khata Entries</span>
                            <span>{entryLimit ? `${usedEntries} / ${entryLimit} used` : `${usedEntries} used (Unlimited)`}</span>
                        </div>
                        <div className="w-full h-2 rounded-full bg-secondary overflow-hidden">
                            <div className="h-full bg-primary rounded-full" style={{ width: `${usagePct}%` }} />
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
                        Staff Access ({subSummary?.seats.used ?? staffList.length} / {subSummary?.seats.max ?? 1} Seats)
                    </CardTitle>
                    <CardDescription>Invite cashiers or managers via WhatsApp without exposing profit margins.</CardDescription>
                </div>
                <Button size="sm" onClick={() => setShowInvite((v) => !v)}>
                    <Plus className="h-4 w-4 mr-1" /> Invite Staff
                </Button>
            </CardHeader>
            <CardContent className="space-y-4">
                {showInvite && (
                    <form onSubmit={handleInviteStaff} className="grid grid-cols-1 sm:grid-cols-4 gap-3 p-3 border rounded-lg bg-secondary/20">
                        <Input placeholder="Staff Name" value={inviteName} onChange={(e) => setInviteName(e.target.value)} required />
                        <Input placeholder="+91 98112 33445" value={invitePhone} onChange={(e) => setInvitePhone(e.target.value)} required />
                        <select
                            value={inviteRole}
                            onChange={(e) => setInviteRole(e.target.value as "CASHIER" | "MANAGER" | "VIEWER")}
                            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                        >
                            <option value="CASHIER">Cashier (no margins)</option>
                            <option value="MANAGER">Manager</option>
                            <option value="VIEWER">Viewer</option>
                        </select>
                        <Button type="submit" disabled={billingBusy}>Send Invite</Button>
                    </form>
                )}

                {staffList.length > 0 ? (
                    <div className="divide-y border rounded-lg">
                        {staffList.map((member) => (
                            <div key={member.id} className="flex items-center justify-between p-3 text-sm">
                                <div>
                                    <p className="font-semibold">{member.name}</p>
                                    <p className="text-xs text-muted-foreground">{member.phone} · {member.role}</p>
                                </div>
                                <div className="flex items-center gap-2">
                                    <span className="text-xs px-2 py-0.5 rounded-full bg-secondary font-medium">{member.status}</span>
                                    {member.role !== "OWNER" && (
                                        <Button size="sm" variant="ghost" onClick={() => handleRevokeStaff(member.id)}>Revoke</Button>
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <p className="text-xs text-muted-foreground">No additional staff members invited yet.</p>
                )}
            </CardContent>
        </Card>

        {shop.whatsapp ? (
            <Card>
                <CardHeader><CardTitle>WhatsApp Active</CardTitle></CardHeader>
                <CardContent>
                     <div className="flex items-center gap-3 p-4 border rounded-lg bg-success/10">
                        <CheckCircle className="text-success h-6 w-6"/>
                        <p className="font-bold">{shop.whatsapp}</p>
                    </div>
                </CardContent>
            </Card>
        ) : <WhatsAppOnboarding shopId={shop.id} />}

        <Card>
            <CardHeader><CardTitle>Store Information</CardTitle></CardHeader>
            <CardContent>
                <Form {...form}>
                <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
                    <FormField
                    control={form.control}
                    name="name"
                    render={({ field }) => (
                        <FormItem>
                        <FormLabel>Shop Name</FormLabel>
                        <FormControl><Input {...field} /></FormControl>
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
                        <FormControl><Input {...field} /></FormControl>
                        <FormMessage />
                        </FormItem>
                    )}
                    />
                    <Button type="submit" disabled={isPending}>{isPending ? "Saving..." : "Save Changes"}</Button>
                </form>
                </Form>
            </CardContent>
        </Card>
    </div>
  );
}
