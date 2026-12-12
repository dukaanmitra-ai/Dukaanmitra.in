"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useEffect, useState, useTransition } from "react";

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
import { coreApi } from "@/lib/core-api";
import { Loader2 } from "lucide-react";

const formSchema = z.object({
  customer_phone: z.string().min(7, "Please select a customer."),
  amount: z.coerce.number().positive("Amount must be positive."),
  item: z.string().optional(),
  type: z.enum(["credit", "payment"]),
});

type FormValues = z.infer<typeof formSchema>;

interface AddLedgerEntryFormProps {
  shopId: string;
  onFinished: () => void;
}

export default function AddLedgerEntryForm({ shopId, onFinished }: AddLedgerEntryFormProps) {
  const { toast } = useToast();
  const [isPending, startTransition] = useTransition();
  const [customers, setCustomers] = useState<Array<{ id: string; phone: string; name?: string }>>([]);
  const [isLoadingCustomers, setIsLoadingCustomers] = useState(true);

  useEffect(() => {
    let cancelled = false;
    if (!shopId) return;
    coreApi
      .listCustomers(shopId, { role: "STORE_OWNER", storeId: shopId })
      .then((list) => {
        if (!cancelled) setCustomers(list);
      })
      .catch((err) => console.error("Failed to fetch customers:", err))
      .finally(() => {
        if (!cancelled) setIsLoadingCustomers(false);
      });
    return () => {
      cancelled = true;
    };
  }, [shopId]);

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      type: "credit",
    },
  });

  const onSubmit = (values: FormValues) => {
    startTransition(async () => {
      const customer = customers.find((c) => c.phone === values.customer_phone);
      if (!customer) {
        toast({ title: "Error", description: "Customer not found.", variant: "destructive" });
        return;
      }

      try {
        const canonicalType = values.type === "credit" ? "UDHAAR" : "PAYMENT";
        await coreApi.createLedgerEntry(
          shopId,
          {
            type: canonicalType,
            amount: values.amount,
            mode: canonicalType === "UDHAAR" ? "UDHAAR" : "CASH",
            source: "APP",
            customerId: customer.id,
            customerPhone: customer.phone,
            customerName: customer.name || customer.phone,
            note: values.item || undefined,
          },
          { role: "STORE_OWNER", storeId: shopId }
        );

        toast({
          title: "Ledger Entry Added!",
          description: `A new transaction for ${customer.name || customer.phone} has been recorded.`,
        });
        onFinished();
      } catch (error: any) {
        toast({
          title: "Error",
          description: error?.message || "Could not save entry and update customer stats.",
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
    return (
      <p className="text-center text-muted-foreground p-8">
        You need to add a customer before you can create a transaction.
      </p>
    );
  }

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <FormField
          control={form.control}
          name="customer_phone"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Customer</FormLabel>
              <Select onValueChange={field.onChange} defaultValue={field.value}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue placeholder="Select a customer" />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {customers.map((customer) => (
                    <SelectItem key={customer.id} value={customer.phone}>
                      {customer.name || customer.phone} ({customer.phone})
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
                <FormLabel>Amount (₹)</FormLabel>
                <FormControl>
                  <Input type="number" step="0.01" placeholder="e.g., 250.50" {...field} />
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
                <FormLabel>Transaction Type</FormLabel>
                <Select onValueChange={field.onChange} defaultValue={field.value}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue placeholder="Select type" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="credit">Credit (Udhaar)</SelectItem>
                    <SelectItem value="payment">Payment (Jama)</SelectItem>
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
              <FormLabel>Item/Description</FormLabel>
              <FormControl>
                <Input placeholder="e.g., Sugar, Milk" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="flex justify-end pt-4">
          <Button type="submit" disabled={isPending}>
            {isPending ? "Adding..." : "Add Entry"}
          </Button>
        </div>
      </form>
    </Form>
  );
}
