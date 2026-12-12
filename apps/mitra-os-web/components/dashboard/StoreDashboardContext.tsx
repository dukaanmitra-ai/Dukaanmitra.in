import React, { createContext, useContext } from "react";
import {
  Customer as CustomerType,
  InventoryItem,
  ParsedTransaction,
  Transaction,
} from "../../types";
import {
  CompletedInvoice,
  InventoryProduct,
} from "../../services/posService";

export interface StoreData {
  id: string;
  name: string;
  gstin?: string;
  totalSales: number;
  totalUdhaar: number;
}

export interface AlertModalTarget {
  title: string;
  desc: string;
  count: number;
  customNudge?: string;
}

export type StaffRole = "OWNER" | "MANAGER" | "CASHIER" | "VIEWER";

export interface StoreDashboardContextValue {
  storeId: string;
  staffRole: StaffRole;
  isDemoMode: boolean;
  basePath: string;
  store: StoreData | null;
  transactions: Transaction[];
  customers: CustomerType[];
  inventoryItems: InventoryItem[];
  posInventory: InventoryProduct[];
  isPosInventoryLoading: boolean;
  isPosInventoryOffline: boolean;
  nextInvoiceNumber: string;
  loadPosInventory: () => Promise<void>;
  setPosInventory: React.Dispatch<React.SetStateAction<InventoryProduct[]>>;
  handlePosCheckoutSuccess: (
    invoice: CompletedInvoice,
    updatedInventory: InventoryProduct[],
    nextNum: string,
  ) => void;
  recordTransaction: (parsed: ParsedTransaction) => Promise<void>;
  addInventoryItem: (item: Omit<InventoryItem, "id" | "updatedAt">) => void;
  adjustInventoryQuantity: (id: string, delta: number) => void;
  openReminderForCustomer: (customer: CustomerType) => void;
  openRemindAll: () => void;
  openAlertAction: (title: string, desc: string, count: number) => Promise<void>;
  triggeredAlerts: Set<string>;
  removingAlerts: Set<string>;
  hiddenAlerts: Set<string>;
}

export const StoreDashboardContext =
  createContext<StoreDashboardContextValue | null>(null);

export const useStoreDashboard = (): StoreDashboardContextValue => {
  const ctx = useContext(StoreDashboardContext);
  if (!ctx) {
    throw new Error(
      "useStoreDashboard must be used within a StoreDashboardProvider",
    );
  }
  return ctx;
};
