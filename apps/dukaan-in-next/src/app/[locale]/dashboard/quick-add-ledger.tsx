"use client";

import { useForm } from "react-hook-form";
import * as z from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { useTransition } from "react";
import { collection, doc, getDoc } from "firebase/firestore";
import { Bot, Loader2 } from "lucide-react";

import { useAuth, useFirestore } from "@/firebase";
import { useToast } from "@/hooks/use-toast";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormMessage } from "@/components/ui/form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const formSchema = z.object({
  query: z.string().min(3, "Please enter a transaction, e.g., '98... Ravi 500 udhaar'"),
});

type FormValues = z.infer<typeof formSchema>;

interface QuickAddLedgerProps {
  shopId: string;
  onEntryAdded: () => void;
}

export default function QuickAddLedger({ shopId, onEntryAdded }: QuickAddLedgerProps) {
  const { toast } = useToast();
  const [isPending, startTransition] = useTransition();
  const firestore = useFirestore();
  const auth = useAuth();

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { query: "" },
  });

  const onSubmit = (values: FormValues) => {
    startTransition(async () => {
      try {
        // 1. Parse the natural language query via server API route (proxies to canonical ai-services parser)
        const parseResponse = await fetch('/api/parse-transaction', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: values.query, shopId }),
        });

        if (!parseResponse.ok) {
          const errPayload = await parseResponse.json().catch(() => ({}));
          throw new Error(errPayload?.error || 'Failed to parse transaction');
        }

        const parsed = await parseResponse.json() as {
          intent?: string;
          entry_type?: 'debit' | 'credit' | null;
          phone?: string;
          customer_name: string;
          amount: number;
          items: string;
          type: 'credit' | 'payment';
          confidence_score: number;
          requires_approval?: boolean;
          message?: string | null;
        };
        
        if (
          parsed.intent === 'CLARIFICATION_REQUIRED' ||
          !parsed.amount ||
          parsed.amount <= 0 ||
          parsed.confidence_score < 0.7
        ) {
            toast({
                title: "Clarification Required",
                description:
                  parsed.message ||
                  "The AI wasn't sure about that. Please include a positive rupee amount or add the entry manually.",
                variant: "destructive"
            });
            return;
        }

        if (!parsed.phone && parsed.customer_name.toLowerCase() === 'customer') {
            toast({
                title: "Customer Not Found",
                description: "Please include the customer's name or 10-digit phone number in the query.",
                variant: "destructive"
            });
            return;
        }

        // 2. Resolve customer phone number if not provided directly in query
        let customerPhone = parsed.phone;
        if (!customerPhone) {
            const customersCollection = collection(firestore, "shops", shopId, "customers");
            const customerRef = doc(customersCollection, parsed.customer_name.toLowerCase().replace(/ /g, '-'));
            const customerDoc = await getDoc(customerRef);

            if (!customerDoc.exists() || !customerDoc.data()?.phone) {
                toast({
                    title: "Phone Number Required",
                    description: `To create a new customer '${parsed.customer_name}', please include their 10-digit phone number.`,
                    variant: "destructive"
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
        const response = await fetch('/api/ledger', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${idToken}`,
            },
            body: JSON.stringify({
                shopId,
                customerPhone,
                customerName: parsed.customer_name,
                amount: parsed.amount,
                item: parsed.items,
                type: parsed.type,
                source: 'app-ai',
            }),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => null);
            throw new Error(errorData?.message || "Failed to add ledger entry with AI. Please try again.");
        }

        toast({
          title: "AI Entry Added!",
          description: `Transaction for ${parsed.customer_name} for ₹${parsed.amount} has been recorded.`,
        });

        form.reset();
        onEntryAdded();

      } catch (error: any) {
        console.error("Error with AI ledger add: ", error);
        toast({
          title: "Error",
          description: error.message || "Failed to add ledger entry with AI. Please try again.",
          variant: "destructive",
        });
      }
    });
  };

  return (
    <Card className="mb-6 bg-gradient-to-br from-primary/10 via-card to-primary/5 border-primary/20">
        <CardHeader>
            <CardTitle className="flex items-center gap-2">
                <Bot className="text-primary"/>
                Quick Add with AI
            </CardTitle>
            <CardDescription>
                Type a transaction in plain English or Hinglish. Try "9876543210 Ravi 150 udhaar" or "Sunita paid 500".
            </CardDescription>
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
                            <Input placeholder="Enter transaction..." {...field} disabled={isPending} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <Button type="submit" disabled={isPending}>
                        {isPending ? <Loader2 className="animate-spin" /> : "Add"}
                    </Button>
                </form>
            </Form>
        </CardContent>
    </Card>
  );
}
