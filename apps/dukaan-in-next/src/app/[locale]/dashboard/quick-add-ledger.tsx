"use client";

import { useMemo, useTransition } from "react";
import { useForm } from "react-hook-form";
import * as z from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { collection, serverTimestamp, doc, getDoc, writeBatch, increment } from "firebase/firestore";
import { Bot, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFirestore, FirestorePermissionError, errorEmitter } from "@/firebase";
import { useToast } from "@/hooks/use-toast";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormMessage } from "@/components/ui/form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type FormValues = {
  query: string;
};

interface QuickAddLedgerProps {
  shopId: string;
  onEntryAdded: () => void;
}

export default function QuickAddLedger({ shopId, onEntryAdded }: QuickAddLedgerProps) {
  const t = useTranslations("Dashboard.quickAdd");
  const { toast } = useToast();
  const [isPending, startTransition] = useTransition();
  const firestore = useFirestore();

  const formSchema = useMemo(
    () =>
      z.object({
        query: z.string().min(3, t("validation.queryMin")),
      }),
    [t]
  );

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { query: "" },
  });

  const onSubmit = (values: FormValues) => {
    startTransition(async () => {
      try {
        const parseResponse = await fetch("/api/parse-transaction", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: values.query }),
        });

        if (!parseResponse.ok) {
          throw new Error(t("toasts.errorDesc"));
        }

        const parsed = (await parseResponse.json()) as {
          phone?: string;
          customer_name: string;
          amount: number;
          items: string;
          type: "credit" | "payment";
          confidence_score: number;
        };

        if (parsed.confidence_score < 0.7) {
          toast({
            title: t("toasts.lowConfidenceTitle"),
            description: t("toasts.lowConfidenceDesc"),
            variant: "destructive",
          });
          return;
        }

        if (!parsed.phone && parsed.customer_name.toLowerCase() === "customer") {
          toast({
            title: t("toasts.customerNotFoundTitle"),
            description: t("toasts.customerNotFoundDesc"),
            variant: "destructive",
          });
          return;
        }

        const batch = writeBatch(firestore);

        const customersCollection = collection(firestore, "shops", shopId, "customers");
        const customerRef = doc(
          customersCollection,
          parsed.phone || parsed.customer_name.toLowerCase().replace(/ /g, "-")
        );
        const customerDoc = await getDoc(customerRef);

        const udhaarAmount = parsed.type === "credit" ? parsed.amount : -parsed.amount;

        if (!customerDoc.exists()) {
          if (!parsed.phone) {
            toast({
              title: t("toasts.phoneRequiredTitle"),
              description: t("toasts.phoneRequiredDesc", { name: parsed.customer_name }),
              variant: "destructive",
            });
            return;
          }
          const newCustomerData = {
            phone: parsed.phone,
            name: parsed.customer_name,
            shop_id: shopId,
            totalUdhaar: udhaarAmount,
            total_spent: parsed.amount,
            visit_count: 1,
            status: "new",
            first_visit: serverTimestamp(),
            last_visit: serverTimestamp(),
            lastPaymentDate: parsed.type === "payment" ? serverTimestamp() : null,
            created_at: serverTimestamp(),
            updated_at: serverTimestamp(),
            reminderCount: 0,
          };
          batch.set(customerRef, newCustomerData);
        } else {
          const updatedCustomerData: any = {
            totalUdhaar: increment(udhaarAmount),
            total_spent: increment(parsed.amount),
            visit_count: increment(1),
            last_visit: serverTimestamp(),
            updated_at: serverTimestamp(),
          };

          if (parsed.type === "payment") {
            updatedCustomerData.lastPaymentDate = serverTimestamp();
            updatedCustomerData.reminderCount = 0;
          }

          batch.update(customerRef, updatedCustomerData);
        }

        const ledgerCollection = collection(firestore, "shops", shopId, "ledger");
        const newLedgerRef = doc(ledgerCollection);
        const ledgerData = {
          id: newLedgerRef.id,
          shop_id: shopId,
          customerPhone: parsed.phone || customerDoc.data()?.phone,
          customerName: parsed.customer_name,
          amount: parsed.amount,
          item: parsed.items,
          type: parsed.type,
          createdAt: serverTimestamp(),
          source: "app-ai",
        };
        batch.set(newLedgerRef, ledgerData);

        await batch.commit();

        toast({
          title: t("toasts.successTitle"),
          description: t("toasts.successDesc", {
            name: parsed.customer_name,
            amount: parsed.amount,
          }),
        });

        form.reset();
        onEntryAdded();
      } catch (error: any) {
        console.error("Error with AI ledger add: ", error);
        if (error.code) {
          const permissionError = new FirestorePermissionError({
            path: `shops/${shopId}/ (batched AI write)`,
            operation: "write",
            requestResourceData: { query: values.query },
          });
          errorEmitter.emit("permission-error", permissionError);
        }
        toast({
          title: t("toasts.errorTitle"),
          description: error.message || t("toasts.errorDesc"),
          variant: "destructive",
        });
      }
    });
  };

  return (
    <Card className="mb-6 bg-gradient-to-br from-primary/10 via-card to-primary/5 border-primary/20">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Bot className="text-primary" />
          {t("title")}
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="flex items-start gap-2">
            <FormField
              control={form.control}
              name="query"
              render={({ field }) => (
                <FormItem className="flex-1">
                  <FormControl>
                    <Input placeholder={t("placeholder")} {...field} disabled={isPending} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <Button type="submit" disabled={isPending}>
              {isPending ? <Loader2 className="animate-spin" /> : t("submit")}
            </Button>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}
