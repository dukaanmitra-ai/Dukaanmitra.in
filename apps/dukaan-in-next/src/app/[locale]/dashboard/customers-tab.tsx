
"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, PlusCircle } from "lucide-react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { coreApi } from "@/lib/core-api";
import { Button } from "@/components/ui/button";
import { PaginationControls } from "@/components/ui/pagination-controls";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import AddCustomerForm from "./add-customer-form";
import { Badge } from "@/components/ui/badge";

interface CustomersTabProps {
  shopId: string;
}

export default function CustomersTab({ shopId }: CustomersTabProps) {
  const [isAddCustomerOpen, setAddCustomerOpen] = useState(false);
  const [customers, setCustomers] = useState<Array<{ id: string; name?: string; phone: string; status?: string; balance?: number; totalUdhaar?: number }>>([]);
  const [isLoading, setIsLoading] = useState(true);

  const fetchCustomers = useCallback(async () => {
    if (!shopId) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const rows = await coreApi.listCustomers(shopId, { storeId: shopId, role: "STORE_OWNER" });
      setCustomers(rows);
    } catch {
      setCustomers([]);
    } finally {
      setIsLoading(false);
    }
  }, [shopId]);

  const PAGE_SIZE = 50;
  const [pageIndex, setPageIndex] = useState(0);

  const refresh = useCallback(
    (reset = false) => {
      if (reset) {
        setPageIndex(0);
      }
      void fetchCustomers();
    },
    [fetchCustomers]
  );

  useEffect(() => {
    setPageIndex(0);
    void fetchCustomers();
  }, [fetchCustomers]);

  const totalPages = Math.max(1, Math.ceil(customers.length / PAGE_SIZE));
  const pagedCustomers = customers.slice(
    pageIndex * PAGE_SIZE,
    (pageIndex + 1) * PAGE_SIZE
  );
  const hasPrevPage = pageIndex > 0;
  const hasNextPage = pageIndex + 1 < totalPages;
  const prevPage = useCallback(() => {
    setPageIndex((p) => Math.max(0, p - 1));
  }, []);
  const nextPage = useCallback(() => {
    setPageIndex((p) => (p + 1 < totalPages ? p + 1 : p));
  }, [totalPages]);

  return (
    <Card>
      <CardHeader className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <CardTitle>Customers</CardTitle>
          <CardDescription>Manage your shop's database.</CardDescription>
        </div>
        <div className="flex items-center gap-2">
            <Dialog open={isAddCustomerOpen} onOpenChange={setAddCustomerOpen}>
            <DialogTrigger asChild>
                <Button><PlusCircle className="mr-2 h-4 w-4" /> Add Customer</Button>
            </DialogTrigger>
            <DialogContent>
                <DialogHeader>
                <DialogTitle>New Customer</DialogTitle>
                <DialogDescription>Add a customer manually.</DialogDescription>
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
        {isLoading && <div className="flex justify-center p-12"><Loader2 className="animate-spin" /></div>}
        {!isLoading && customers?.length === 0 && (
          <p className="text-center py-12 text-muted-foreground">
            {hasPrevPage ? "No more customers on this page." : "No customers yet."}
          </p>
        )}
        {!isLoading && customers && customers.length > 0 && (
            <div className="border rounded-md">
                <Table>
                <TableHeader>
                    <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Phone</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Total Udhaar</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {pagedCustomers.map((c) => (
                    <TableRow key={c.id || c.phone}>
                        <TableCell className="font-medium">{c.name || c.phone}</TableCell>
                        <TableCell>{c.phone}</TableCell>
                        <TableCell><Badge variant="secondary">{c.status || "active"}</Badge></TableCell>
                        <TableCell className="text-right font-bold">₹{((c.balance ?? c.totalUdhaar) || 0).toFixed(2)}</TableCell>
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
