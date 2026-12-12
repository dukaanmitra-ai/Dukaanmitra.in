
"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useState, useTransition } from "react";
import { doc, serverTimestamp, updateDoc } from "firebase/firestore";
import { format, differenceInDays, isFuture } from "date-fns";
import { ShieldCheck, Clock, CheckCircle, Loader2, Sparkles } from 'lucide-react';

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
    return "Free Trial · 90 days left";
  };

  return (
    <div className="space-y-6">
        <Card className="rounded-2xl border-slate-200/80 shadow-sm">
            <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                    <CardTitle>Plan &amp; Billing</CardTitle>
                    <CardDescription>Manage your DukaanMitra subscription and upgrade via Razorpay.</CardDescription>
                </div>
                <Button asChild variant="outline" size="sm" className="rounded-xl">
                    <Link href="/pricing">Compare All Plans</Link>
                </Button>
            </CardHeader>
            <CardContent className="space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                    <div className="flex items-center gap-3 p-4 border rounded-xl bg-secondary/30">
                        <ShieldCheck className="text-primary h-6 w-6 shrink-0" />
                        <div>
                            <p className="text-xs text-muted-foreground">Current Plan</p>
                            <p className="text-sm font-bold uppercase">{shop.plan || "free"} Plan</p>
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
                        <Button
                            onClick={() => handleActivatePlan("merchant-pro", "Merchant Pro")}
                            disabled={activatingPlan !== null}
                            className="rounded-xl bg-[#5B45FF] hover:bg-[#4A35E0] text-white font-bold text-xs px-5"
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
