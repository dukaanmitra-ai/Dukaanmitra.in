"use client";

import { ReactNode, useEffect } from "react";
import { useRouter } from "@/i18n/routing";
import { useTranslations } from "next-intl";
import { useUser, useAuth } from "@/firebase";
import { Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

export default function DashboardGuard({ children }: { children: ReactNode }) {
  const t = useTranslations("Dashboard.layout");
  const { user, isUserLoading } = useUser();
  const router = useRouter();
  const { toast } = useToast();
  const auth = useAuth();

  useEffect(() => {
    if (isUserLoading) return;

    if (!user) {
      router.replace("/login");
      return;
    }

    if (user.status === "suspended" && auth) {
      auth.signOut();
      toast({
        title: t("suspendedTitle"),
        description: t("suspendedDesc"),
        variant: "destructive",
      });
      router.replace("/login");
    }
  }, [user, isUserLoading, router, auth, toast, t]);

  if (isUserLoading || !user) {
    return (
      <div className="flex min-h-[calc(100vh-theme(spacing.14))] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return <>{children}</>;
}
