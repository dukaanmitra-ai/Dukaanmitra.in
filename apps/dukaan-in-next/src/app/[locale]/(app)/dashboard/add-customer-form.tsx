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
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { coreApi } from "@/lib/core-api";

const formSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters."),
  phone: z.string().regex(/^\d{10}$/, "Please enter a valid 10-digit phone number."),
});

type FormValues = z.infer<typeof formSchema>;

interface AddCustomerFormProps {
  shopId: string;
  onFinished: () => void;
}

export default function AddCustomerForm({ shopId, onFinished }: AddCustomerFormProps) {
  const { toast } = useToast();
  const [isPending, startTransition] = useTransition();

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { name: "", phone: "" },
  });

  const onSubmit = (values: FormValues) => {
    startTransition(async () => {
      try {
        await coreApi.createCustomer(
          shopId,
          {
            name: values.name,
            phone: values.phone,
            balance: 0,
            status: "new",
          },
          { role: "STORE_OWNER", storeId: shopId }
        );

        toast({
          title: "Customer Added!",
          description: `${values.name} has been added to your customer list.`,
        });
        onFinished();
      } catch (error: any) {
        toast({
          title: "Error",
          description: error?.message || "Failed to add customer. Please try again.",
          variant: "destructive",
        });
      }
    });
  };

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <FormField
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Customer Name</FormLabel>
              <FormControl>
                <Input placeholder="e.g., Rohan Sharma" {...field} />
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
              <FormLabel>Phone Number</FormLabel>
              <FormControl>
                <Input placeholder="10-digit mobile number" type="tel" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="flex justify-end pt-4">
          <Button type="submit" disabled={isPending}>
            {isPending ? "Adding Customer..." : "Add Customer"}
          </Button>
        </div>
      </form>
    </Form>
  );
}
