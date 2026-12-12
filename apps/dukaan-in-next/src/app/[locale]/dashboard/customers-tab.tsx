"use client";

import { useState } from "react";
import { collection, query, orderBy } from "firebase/firestore";
import { Loader2, PlusCircle } from "lucide-react";
import { useTranslations } from "next-intl";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { usePaginatedCollection, useFirestore, useMemoFirebase } from "@/firebase";
import type { Customer } from "@/docs/backend-types";
import { Button } from "@/components/ui/button";
import { PaginationControls } from "@/components/ui/pagination-controls";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import AddCustomerForm from "./add-customer-form";
import { Badge } from "@/components/ui/badge";

interface CustomersTabProps {
  shopId: string;
}

export default function CustomersTab({ shopId }: CustomersTabProps) {
  const t = useTranslations("Dashboard.customers");
  const firestore = useFirestore();
  const [isAddCustomerOpen, setAddCustomerOpen] = useState(false);

  const queryRef = useMemoFirebase(() => {
    if (!shopId) return null;
    return query(collection(firestore, "shops", shopId, "customers"), orderBy("created_at", "desc"));
  }, [firestore, shopId]);

  const {
    data: customers,
    isLoading,
    hasNextPage,
    hasPrevPage,
    nextPage,
    prevPage,
    refresh,
  } = usePaginatedCollection<Customer>(queryRef, 50);

  const getStatusLabel = (status?: string) => {
    switch (status) {
      case "new":
        return t("statuses.new");
      case "regular":
        return t("statuses.regular");
      case "vip":
        return t("statuses.vip");
      case "at_risk":
        return t("statuses.at_risk");
      default:
        return status || t("statuses.new");
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </div>
        <div className="flex items-center gap-2">
          <Dialog open={isAddCustomerOpen} onOpenChange={setAddCustomerOpen}>
            <DialogTrigger asChild>
              <Button>
                <PlusCircle className="mr-2 h-4 w-4" /> {t("addCustomer")}
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t("dialogTitle")}</DialogTitle>
                <DialogDescription>{t("dialogDesc")}</DialogDescription>
              </DialogHeader>
              <AddCustomerForm
                shopId={shopId}
                onFinished={() => {
                  setAddCustomerOpen(false);
                  refresh(true);
                }}
              />
            </DialogContent>
          </Dialog>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading && (
          <div className="flex justify-center p-12">
            <Loader2 className="animate-spin" />
          </div>
        )}
        {!isLoading && customers?.length === 0 && (
          <p className="text-center py-12 text-muted-foreground">
            {hasPrevPage ? t("emptyPage") : t("empty")}
          </p>
        )}
        {!isLoading && customers && customers.length > 0 && (
          <div className="border rounded-md">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.name")}</TableHead>
                  <TableHead>{t("columns.phone")}</TableHead>
                  <TableHead>{t("columns.status")}</TableHead>
                  <TableHead className="text-right">{t("columns.totalUdhaar")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {customers.map((c) => (
                  <TableRow key={c.phone}>
                    <TableCell className="font-medium">{c.name}</TableCell>
                    <TableCell>{c.phone}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{getStatusLabel(c.status)}</Badge>
                    </TableCell>
                    <TableCell className="text-right font-bold">
                      ₹{(c.totalUdhaar || 0).toFixed(2)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {(hasPrevPage || hasNextPage || (customers && customers.length > 0)) && (
          <PaginationControls
            hasPrevPage={hasPrevPage}
            hasNextPage={hasNextPage}
            isLoading={isLoading}
            onPrevPage={prevPage}
            onNextPage={nextPage}
            onRefresh={() => refresh()}
          />
        )}
      </CardContent>
    </Card>
  );
}
