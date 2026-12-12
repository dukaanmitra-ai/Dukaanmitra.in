"use client";

import { useMemo, useTransition } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { collection } from "firebase/firestore";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { useAuth, useFirestore, useCollection, useMemoFirebase } from "@/firebase";
import type { Customer } from "@/docs/backend-types";
import { Loader2 } from "lucide-react";

type FormValues = {
  customer_phone: string;
  amount: number;
  item?: string;
  type: "credit" | "payment";
};

interface AddLedgerEntryFormProps {
  shopId: string;
  onFinished: () => void;
}

export default function AddLedgerEntryForm({ shopId, onFinished }: AddLedgerEntryFormProps) {
  const t = useTranslations("Dashboard.addLedger");
  const { toast } = useToast();
  const [isPending, startTransition] = useTransition();
  const firestore = useFirestore();
  const auth = useAuth();

  const formSchema = useMemo(
    () =>
      z.object({
        customer_phone: z.string().min(10, t("validation.customerRequired")),
        amount: z.coerce.number().positive(t("validation.amountPositive")),
        item: z.string().optional(),
        type: z.enum(["credit", "payment"]),
      }),
    [t]
  );

  const customersQuery = useMemoFirebase(() => {
    if (!shopId) return null;
    return collection(firestore, "shops", shopId, "customers");
  }, [firestore, shopId]);

  const { data: customers, isLoading: isLoadingCustomers } = useCollection<Customer>(customersQuery);

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      type: "credit",
    },
  });

  const onSubmit = (values: FormValues) => {
    if (!customers) return;

    startTransition(async () => {
      const customer = customers.find((c) => c.phone === values.customer_phone);
      if (!customer) {
        toast({ title: t("errorTitle"), description: t("customerNotFound"), variant: "destructive" });
        return;
      }
      try {
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) {
          throw new Error("Authentication required. Please sign in again.");
        }

        const response = await fetch('/api/ledger', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            shopId,
            customerPhone: values.customer_phone,
            customerName: customer.name,
            amount: values.amount,
            item: values.item,
            type: values.type,
            source: 'app',
          }),
        });

        if (!response.ok) {
          const errorData = await response.json().catch(() => null);
          throw new Error(errorData?.message || "Could not save entry.");
        }

        toast({
          title: t("successTitle"),
          description: t("successDesc", { name: customer.name || customer.phone }),
        });
        onFinished();
      } catch (serverError: any) {
        toast({
          title: t("errorTitle"),
          description: serverError?.message || t("saveError"),
          variant: "destructive",
        });
      }
    });
  };

  if (isLoadingCustomers) {
    return (
      <div className="flex justify-center items-center p-8">
        <Loader2 className="animate-spin" />
      </div>
    );
  }

  if (!customers || customers.length === 0) {
    return <p className="text-center text-muted-foreground p-8">{t("noCustomers")}</p>;
  }

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <FormField
          control={form.control}
          name="customer_phone"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("customerLabel")}</FormLabel>
              <Select onValueChange={field.onChange} defaultValue={field.value}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue placeholder={t("customerPlaceholder")} />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {customers.map((customer) => (
                    <SelectItem key={customer.phone} value={customer.phone}>
                      {customer.name} ({customer.phone})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="grid grid-cols-2 gap-4">
          <FormField
            control={form.control}
            name="amount"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("amountLabel")}</FormLabel>
                <FormControl>
                  <Input type="number" step="0.01" placeholder={t("amountPlaceholder")} {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="type"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("typeLabel")}</FormLabel>
                <Select onValueChange={field.onChange} defaultValue={field.value}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue placeholder={t("typePlaceholder")} />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="credit">{t("creditOption")}</SelectItem>
                    <SelectItem value="payment">{t("paymentOption")}</SelectItem>
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
        <FormField
          control={form.control}
          name="item"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("itemLabel")}</FormLabel>
              <FormControl>
                <Input placeholder={t("itemPlaceholder")} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="flex justify-end pt-4">
          <Button type="submit" disabled={isPending}>
            {isPending ? t("submitting") : t("submit")}
          </Button>
        </div>
      </form>
    </Form>
  );
}
