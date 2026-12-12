import React from "react";
import { Navigate } from "react-router-dom";
import { TeamBillingPanel } from "../TeamBillingPanel";
import { useStoreDashboard } from "./StoreDashboardContext";

export const TeamBillingModule: React.FC = () => {
  const { storeId, transactions, staffRole, basePath } = useStoreDashboard();

  if (staffRole !== "OWNER") {
    return <Navigate to={basePath} replace />;
  }

  return <TeamBillingPanel storeId={storeId} transactions={transactions} />;
};
