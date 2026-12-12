"use client";

import { useMemo, useTransition } from "react";
import { useForm } from "react-hook-form";
import * as z from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { collection, doc, getDoc } from "firebase/firestore";
import { Bot, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth, useFirestore } from "@/firebase";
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
  const auth = useAuth();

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

        // 2. Resolve customer phone number if not provided directly in query
        let customerPhone = parsed.phone;
        if (!customerPhone) {
          const customersCollection = collection(firestore, "shops", shopId, "customers");
          const customerRef = doc(
            customersCollection,
            parsed.customer_name.toLowerCase().replace(/ /g, "-")
          );
          const customerDoc = await getDoc(customerRef);

          if (!customerDoc.exists() || !customerDoc.data()?.phone) {
            toast({
              title: t("toasts.phoneRequiredTitle"),
              description: t("toasts.phoneRequiredDesc", { name: parsed.customer_name }),
              variant: "destructive",
            });
            return;
          }
          customerPhone = customerDoc.data()?.phone;
        }

        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) {
          throw new Error("Authentication required. Please sign in again.");
        }

        // 3. Submit through authenticated server boundary (LedgerService)
        const response = await fetch("/api/ledger", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            shopId,
            customerPhone,
            customerName: parsed.customer_name,
            amount: parsed.amount,
            item: parsed.items,
            type: parsed.type,
            source: "app-ai",
          }),
        });

        if (!response.ok) {
          const errorData = await response.json().catch(() => null);
          throw new Error(errorData?.message || t("toasts.errorDesc"));
        }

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
