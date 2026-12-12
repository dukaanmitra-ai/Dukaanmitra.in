"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useTransition } from "react";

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
import { createStoreLedgerEntry } from "@/lib/core-engine-client";

const formSchema = z.object({
  customer_name: z.string().min(1, "Please enter a customer name."),
  customer_phone: z.string().min(10, "Please enter a valid 10-digit phone number."),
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

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      customer_name: "",
      customer_phone: "",
      type: "credit",
    },
  });

  const onSubmit = (values: FormValues) => {
    startTransition(async () => {
      try {
        const res = await createStoreLedgerEntry({
          storeId: shopId,
          customerName: values.customer_name,
          customerPhone: values.customer_phone,
          amount: values.amount,
          entryType: values.type,
          description: values.item,
          source: "CONSUMER_APP",
        });

        toast({
          title: res.requiresApproval ? "Approval Requested" : "Ledger Entry Added!",
          description: res.requiresApproval
            ? `High-value entry for ${values.customer_name} has been queued for super_admin approval.`
            : `A new transaction for ${values.customer_name} has been recorded in core-engine.`,
        });
        onFinished();
      } catch (err: any) {
        toast({
          title: "Error",
          description: err?.message || "Could not save entry to core-engine.",
          variant: "destructive",
        });
      }
    });
  };

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <FormField
            control={form.control}
            name="customer_name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Customer Name</FormLabel>
                <FormControl>
                  <Input placeholder="e.g., Ramesh Kumar" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="customer_phone"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Customer Phone</FormLabel>
                <FormControl>
                  <Input placeholder="9876543210" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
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
