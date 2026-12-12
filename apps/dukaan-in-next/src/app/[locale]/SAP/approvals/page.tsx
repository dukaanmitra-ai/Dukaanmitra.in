'use client';

import ApprovalQueue from '@/components/approvals/approval-queue';

export default function SuperAdminApprovalsPage() {
  return (
    <div className="w-full">
      <ApprovalQueue mode="sap" />
    </div>
  );
}
