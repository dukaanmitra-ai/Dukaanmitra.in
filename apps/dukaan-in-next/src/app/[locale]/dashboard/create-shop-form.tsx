"use client";

import { useMemo, useTransition } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { collection, serverTimestamp, doc, writeBatch } from "firebase/firestore";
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
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { useFirestore, useUser, FirestorePermissionError, errorEmitter } from "@/firebase";
import { Sparkles, ArrowRight } from "lucide-react";

type FormValues = {
  name: string;
  phone: string;
};

export default function CreateShopForm({ onShopCreated }: { onShopCreated: (id: string) => void }) {
  const t = useTranslations("Dashboard.createShop");
  const { toast } = useToast();
  const [isPending, startTransition] = useTransition();
  const firestore = useFirestore();
  const { user } = useUser();

  const formSchema = useMemo(
    () =>
      z.object({
        name: z.string().min(2, t("validation.nameMin")),
        phone: z.string().min(10, t("validation.phoneMin")),
      }),
    [t]
  );

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { name: "", phone: "" },
  });

  const onSubmit = (values: FormValues) => {
    if (!user) return;

    startTransition(async () => {
      const batch = writeBatch(firestore!);
      const newShopRef = doc(collection(firestore!, "shops"));
      const shopId = newShopRef.id;

      const shopData = {
        id: shopId,
        owner_id: user.uid,
        name: values.name,
        phone: values.phone,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
        plan: "basic",
        status: "trial",
        trial_ends_at: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
        settings: {
          language: "hinglish",
          currency: "INR",
          timezone: "Asia/Kolkata",
          allow_credit: true,
          credit_limit_per_transaction: 10000,
        },
      };
      batch.set(newShopRef, shopData);

      const userProfileRef = doc(firestore!, "users", user.uid);
      batch.set(userProfileRef, { shopId }, { merge: true });

      try {
        await batch.commit();
        toast({ title: t("successTitle"), description: t("successDesc") });
        onShopCreated(shopId);
      } catch {
        const permissionError = new FirestorePermissionError({
          path: newShopRef.path,
          operation: "write",
          requestResourceData: { shop: shopData },
        });
        errorEmitter.emit("permission-error", permissionError);
        toast({ title: t("errorTitle"), description: t("errorDesc"), variant: "destructive" });
      }
    });
  };

  return (
    <Card className="max-w-md mx-auto border-2 border-primary/20 shadow-xl overflow-hidden">
      <div className="bg-primary/10 p-4 flex items-center justify-center gap-2 border-b border-primary/10">
        <Sparkles className="text-primary h-5 w-5" />
        <span className="font-bold text-primary uppercase tracking-widest text-xs">
          {t("pilotBadge")}
        </span>
      </div>
      <CardHeader>
        <CardTitle className="font-headline text-2xl text-center">{t("title")}</CardTitle>
        <CardDescription className="text-center">{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="font-bold uppercase text-[10px] tracking-wider text-muted-foreground">
                    {t("nameLabel")}
                  </FormLabel>
                  <FormControl>
                    <Input placeholder={t("namePlaceholder")} className="h-12 text-lg" {...field} />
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
                  <FormLabel className="font-bold uppercase text-[10px] tracking-wider text-muted-foreground">
                    {t("phoneLabel")}
                  </FormLabel>
                  <FormControl>
                    <Input placeholder={t("phonePlaceholder")} className="h-12 text-lg" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <Button
              type="submit"
              className="w-full h-14 text-lg font-black uppercase tracking-widest rounded-xl shadow-lg"
              disabled={isPending}
            >
              {isPending ? t("submitting") : t("submit")}
              <ArrowRight className="ml-2" />
            </Button>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}
