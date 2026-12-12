"use client";

import { useForm } from "react-hook-form";
import * as z from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { useState, useTransition } from "react";
import { collection, serverTimestamp, doc, getDoc, writeBatch, increment } from "firebase/firestore";
import { AlertTriangle, Bot, Check, Loader2, X } from "lucide-react";

import { useFirestore, FirestorePermissionError, errorEmitter } from "@/firebase";
import { useToast } from "@/hooks/use-toast";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormMessage } from "@/components/ui/form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const formSchema = z.object({
  query: z.string().min(3, "Please enter a transaction, e.g., '98... Ravi 500 udhaar'"),
});

type FormValues = z.infer<typeof formSchema>;

interface ParsedTransactionResult {
  phone?: string;
  customer_name: string;
  amount: number;
  items: string;
  type: "credit" | "payment";
  confidence_score: number;
}

interface PendingReviewState {
  rawQuery: string;
  originalParse: ParsedTransactionResult;
  customer_name: string;
  phone: string;
  amount: string;
  items: string;
  type: "credit" | "payment";
}

interface QuickAddLedgerProps {
  shopId: string;
  onEntryAdded: () => void;
}

export default function QuickAddLedger({ shopId, onEntryAdded }: QuickAddLedgerProps) {
  const { toast } = useToast();
  const [isPending, startTransition] = useTransition();
  const [pendingReview, setPendingReview] = useState<PendingReviewState | null>(null);
  const firestore = useFirestore();

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { query: "" },
  });

  const onSubmit = (values: FormValues) => {
    startTransition(async () => {
      try {
        // 1. Parse the natural language query with tenant-scoped corrections
        const parseResponse = await fetch("/api/parse-transaction", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: values.query, shopId }),
        });

        if (!parseResponse.ok) {
          throw new Error("Failed to parse transaction");
        }

        const parsed = (await parseResponse.json()) as ParsedTransactionResult;

        // Always open the editable confirmation card, including low-confidence (< 0.7) parses
        setPendingReview({
          rawQuery: values.query.trim(),
          originalParse: parsed,
          customer_name: parsed.customer_name || "Customer",
          phone: parsed.phone || "",
          amount: String(parsed.amount ?? 0),
          items: parsed.items || "Unknown",
          type: parsed.type,
        });

        if (parsed.confidence_score < 0.7) {
          toast({
            title: "Low Confidence — Review & Edit",
            description: "Please verify or correct the parsed fields below before saving. Your edit will improve future parses.",
          });
        }
      } catch (error: any) {
        console.error("Error parsing AI ledger entry: ", error);
        toast({
          title: "Error",
          description: error.message || "Failed to parse transaction. Please try again.",
          variant: "destructive",
        });
      }
    });
  };

  const handleConfirmReview = () => {
    if (!pendingReview) return;

    startTransition(async () => {
      try {
        const cleanName = pendingReview.customer_name.trim() || "Customer";
        const cleanPhone = pendingReview.phone.trim();
        const numericAmount = Number(pendingReview.amount);
        const cleanItems = pendingReview.items.trim() || "Unknown";
        const txType = pendingReview.type;

        if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
          toast({
            title: "Invalid Amount",
            description: "Please enter a valid positive transaction amount.",
            variant: "destructive",
          });
          return;
        }

        if (!cleanPhone && cleanName.toLowerCase() === "customer") {
          toast({
            title: "Customer Required",
            description: "Please enter the customer's name or 10-digit phone number.",
            variant: "destructive",
          });
          return;
        }

        const batch = writeBatch(firestore);

        // 2. Determine Customer and Prepare updates
        const customersCollection = collection(firestore, "shops", shopId, "customers");
        const customerRef = doc(customersCollection, cleanPhone || cleanName.toLowerCase().replace(/ /g, "-"));
        const customerDoc = await getDoc(customerRef);

        const udhaarAmount = txType === "credit" ? numericAmount : -numericAmount;

        if (!customerDoc.exists()) {
          if (!cleanPhone) {
            toast({
              title: "Phone Number Required",
              description: `To create a new customer '${cleanName}', please include their 10-digit phone number.`,
              variant: "destructive",
            });
            return;
          }
          // Case 1: NEW CUSTOMER
          const newCustomerData = {
            phone: cleanPhone,
            name: cleanName,
            shop_id: shopId,
            totalUdhaar: udhaarAmount,
            total_spent: numericAmount,
            visit_count: 1,
            status: "new",
            first_visit: serverTimestamp(),
            last_visit: serverTimestamp(),
            lastPaymentDate: txType === "payment" ? serverTimestamp() : null,
            created_at: serverTimestamp(),
            updated_at: serverTimestamp(),
            reminderCount: 0,
          };
          batch.set(customerRef, newCustomerData);
        } else {
          // Case 2: EXISTING CUSTOMER
          const updatedCustomerData: any = {
            totalUdhaar: increment(udhaarAmount),
            total_spent: increment(numericAmount),
            visit_count: increment(1),
            last_visit: serverTimestamp(),
            updated_at: serverTimestamp(),
          };

          if (txType === "payment") {
            updatedCustomerData.lastPaymentDate = serverTimestamp();
            updatedCustomerData.reminderCount = 0; // Reset on payment
          }

          batch.update(customerRef, updatedCustomerData);
        }

        // 3. Create Immutable Ledger Entry
        const ledgerCollection = collection(firestore, "shops", shopId, "ledger");
        const newLedgerRef = doc(ledgerCollection);
        const ledgerData = {
          id: newLedgerRef.id,
          shop_id: shopId,
          customerPhone: cleanPhone || customerDoc.data()?.phone,
          customerName: cleanName,
          amount: numericAmount,
          item: cleanItems,
          type: txType,
          createdAt: serverTimestamp(),
          source: "app-ai",
        };
        batch.set(newLedgerRef, ledgerData);

        // 4. Persist verified correction to shops/{shopId}/khata_corrections
        const orig = pendingReview.originalParse;
        const wasEdited =
          cleanName !== orig.customer_name ||
          cleanPhone !== (orig.phone || "") ||
          numericAmount !== orig.amount ||
          cleanItems !== orig.items ||
          txType !== orig.type;

        if (wasEdited || orig.confidence_score < 0.7) {
          const correctionsCollection = collection(firestore, "shops", shopId, "khata_corrections");
          const correctionRef = doc(correctionsCollection);
          batch.set(correctionRef, {
            id: correctionRef.id,
            shop_id: shopId,
            raw_query: pendingReview.rawQuery,
            original_parse: orig,
            corrected_parse: {
              phone: cleanPhone || undefined,
              customer_name: cleanName,
              amount: numericAmount,
              items: cleanItems,
              type: txType,
            },
            was_edited: wasEdited,
            confidence_score: orig.confidence_score,
            verified: true,
            ledger_id: newLedgerRef.id,
            createdAt: serverTimestamp(),
          });
        }

        // 5. Commit the batch
        await batch.commit();

        toast({
          title: wasEdited ? "AI Entry Saved & Correction Learned!" : "AI Entry Added!",
          description: `Transaction for ${cleanName} for ₹${numericAmount} has been recorded.`,
        });

        setPendingReview(null);
        form.reset();
        onEntryAdded();
      } catch (error: any) {
        console.error("Error with AI ledger add: ", error);
        if (error.code) {
          const permissionError = new FirestorePermissionError({
            path: `shops/${shopId}/ (batched AI write)`,
            operation: "write",
            requestResourceData: { query: pendingReview.rawQuery },
          });
          errorEmitter.emit("permission-error", permissionError);
        }
        toast({
          title: "Error",
          description: error.message || "Failed to add ledger entry with AI. Please try again.",
          variant: "destructive",
        });
      }
    });
  };

  const isLowConfidence = pendingReview !== null && pendingReview.originalParse.confidence_score < 0.7;

  return (
    <Card className="mb-6 bg-gradient-to-br from-primary/10 via-card to-primary/5 border-primary/20">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Bot className="text-primary" />
          Quick Add with AI
        </CardTitle>
        <CardDescription>
          Type a transaction in plain English or Hinglish. Try "9876543210 Ravi 150 udhaar" or "Sunita paid 500".
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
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
              {isPending ? <Loader2 className="animate-spin" /> : "Parse"}
            </Button>
          </form>
        </Form>

        {pendingReview && (
          <div className="rounded-lg border border-border bg-background/80 p-4 space-y-3" data-testid="khata-review-card">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-medium">Review & Confirm Parsed Entry</div>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${
                  isLowConfidence
                    ? "bg-amber-500/15 text-amber-600"
                    : "bg-emerald-500/15 text-emerald-600"
                }`}
              >
                {isLowConfidence && <AlertTriangle className="h-3 w-3" />}
                Confidence: {Math.round(pendingReview.originalParse.confidence_score * 100)}%
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-muted-foreground">Customer Name</label>
                <Input
                  value={pendingReview.customer_name}
                  onChange={(e) => setPendingReview({ ...pendingReview, customer_name: e.target.value })}
                  disabled={isPending}
                />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Phone (10-digit)</label>
                <Input
                  value={pendingReview.phone}
                  onChange={(e) => setPendingReview({ ...pendingReview, phone: e.target.value })}
                  placeholder="9876543210"
                  disabled={isPending}
                />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Amount (₹)</label>
                <Input
                  type="number"
                  value={pendingReview.amount}
                  onChange={(e) => setPendingReview({ ...pendingReview, amount: e.target.value })}
                  disabled={isPending}
                />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Items</label>
                <Input
                  value={pendingReview.items}
                  onChange={(e) => setPendingReview({ ...pendingReview, items: e.target.value })}
                  disabled={isPending}
                />
              </div>
              <div className="sm:col-span-2 flex items-center gap-2">
                <Button
                  type="button"
                  variant={pendingReview.type === "credit" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setPendingReview({ ...pendingReview, type: "credit" })}
                  disabled={isPending}
                >
                  Udhaar (Credit)
                </Button>
                <Button
                  type="button"
                  variant={pendingReview.type === "payment" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setPendingReview({ ...pendingReview, type: "payment" })}
                  disabled={isPending}
                >
                  Jama (Payment)
                </Button>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setPendingReview(null)}
                disabled={isPending}
              >
                <X className="h-4 w-4 mr-1" />
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleConfirmReview}
                disabled={isPending}
              >
                {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Check className="h-4 w-4 mr-1" />}
                Confirm & Save
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
