"use client";

import { useMemo, useTransition } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { serverTimestamp, doc, setDoc } from "firebase/firestore";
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
import { useToast } from "@/hooks/use-toast";
import { useFirestore, FirestorePermissionError, errorEmitter } from "@/firebase";

type FormValues = {
  name: string;
  phone: string;
};

interface AddCustomerFormProps {
  shopId: string;
  onFinished: () => void;
}

export default function AddCustomerForm({ shopId, onFinished }: AddCustomerFormProps) {
  const t = useTranslations("Dashboard.addCustomer");
  const { toast } = useToast();
  const [isPending, startTransition] = useTransition();
  const firestore = useFirestore();

  const formSchema = useMemo(
    () =>
      z.object({
        name: z.string().min(2, t("validation.nameMin")),
        phone: z.string().regex(/^\d{10}$/, t("validation.phoneInvalid")),
      }),
    [t]
  );

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { name: "", phone: "" },
  });

  const onSubmit = (values: FormValues) => {
    startTransition(() => {
      const customerRef = doc(firestore, "shops", shopId, "customers", values.phone);

      const customerData = {
        shop_id: shopId,
        name: values.name,
        phone: values.phone,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
        status: "new",
        visit_count: 0,
        total_spent: 0,
        totalUdhaar: 0,
      };

      setDoc(customerRef, customerData)
        .then(() => {
          toast({
            title: t("successTitle"),
            description: t("successDesc", { name: values.name }),
          });
          onFinished();
        })
        .catch(() => {
          const permissionError = new FirestorePermissionError({
            path: customerRef.path,
            operation: "create",
            requestResourceData: customerData,
          });
          errorEmitter.emit("permission-error", permissionError);
          toast({
            title: t("errorTitle"),
            description: t("errorDesc"),
            variant: "destructive",
          });
        });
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
              <FormLabel>{t("nameLabel")}</FormLabel>
              <FormControl>
                <Input placeholder={t("namePlaceholder")} {...field} />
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
              <FormLabel>{t("phoneLabel")}</FormLabel>
              <FormControl>
                <Input placeholder={t("phonePlaceholder")} type="tel" {...field} />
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
