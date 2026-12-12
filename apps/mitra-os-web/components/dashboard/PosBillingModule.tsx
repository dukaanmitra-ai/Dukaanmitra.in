import React from "react";
import { PosBillingTab } from "../pos/PosBillingTab";
import { DEMO_STORE_GSTIN } from "../../services/posService";
import { useStoreDashboard } from "./StoreDashboardContext";

export const PosBillingModule: React.FC = () => {
  const {
    storeId,
    store,
    posInventory,
    nextInvoiceNumber,
    handlePosCheckoutSuccess,
  } = useStoreDashboard();

  return (
    <PosBillingTab
      storeId={storeId}
      storeName={store?.name || "Sharma Kirana & General Store"}
      storeGstin={store?.gstin || DEMO_STORE_GSTIN}
      inventory={posInventory}
      nextInvoiceNumber={nextInvoiceNumber}
      onCheckoutSuccess={handlePosCheckoutSuccess}
    />
  );
};
