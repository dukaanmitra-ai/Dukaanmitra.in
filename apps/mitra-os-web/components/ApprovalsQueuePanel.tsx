import React, { useEffect, useState } from 'react';
import { CheckCircle2, XCircle, ShieldAlert, RefreshCw } from 'lucide-react';
import { ApprovalProposalDTO, coreEngineClient } from '../services/coreEngineClient';
import { Button } from './ui/Button';
import { Card } from './ui/Card';

export const ApprovalsQueuePanel: React.FC = () => {
  const [proposals, setProposals] = useState<ApprovalProposalDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadProposals = async () => {
    try {
      setError(null);
      const list = await coreEngineClient.listApprovals({ status: 'PENDING_APPROVAL' });
      setProposals(list);
    } catch (err: any) {
      setError(err?.message || 'Unable to reach core-engine approval queue');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProposals();
    const unsubscribe = coreEngineClient.subscribeToApprovals(() => {
      loadProposals();
    });
    return () => unsubscribe();
  }, []);

  const handleApprove = async (id: string) => {
    setBusyId(id);
    try {
      await coreEngineClient.approveProposal(id, 'Approved via Studio OS Super Admin Queue');
      await loadProposals();
    } catch (err: any) {
      setError(err?.message || 'Approval failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (id: string) => {
    setBusyId(id);
    try {
      await coreEngineClient.rejectProposal(id, 'Rejected via Studio OS Super Admin Queue');
      await loadProposals();
    } catch (err: any) {
      setError(err?.message || 'Rejection failed');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-5 h-5 text-amber-600" />
          <div>
            <h2 className="text-lg font-semibold">Canonical Approval Queue (core-engine)</h2>
            <p className="text-xs text-gray-500">
              Real-time human-in-the-loop approvals synced across Studio OS, Desktop (.exe), and Android.
            </p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={loadProposals}>
          <RefreshCw className="w-4 h-4 mr-1" /> Refresh
        </Button>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 text-red-700 text-xs">{error}</div>
      )}

      {loading ? (
        <p className="text-sm text-gray-500">Loading pending approvals...</p>
      ) : proposals.length === 0 ? (
        <p className="text-sm text-gray-500">No pending approvals in queue.</p>
      ) : (
        <div className="space-y-3">
          {proposals.map((p) => (
            <div
              key={p.id}
              className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-4 rounded-xl border border-gray-200 bg-gray-50"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold uppercase px-2 py-0.5 rounded bg-amber-100 text-amber-800">
                    {p.actionType}
                  </span>
                  <span className="text-xs text-gray-500">Store: {p.storeId}</span>
                  <span className="text-xs text-gray-500">Source: {p.source}</span>
                </div>
                <p className="text-sm font-medium text-gray-900">
                  {p.payload?.customerName ? `${p.payload.customerName} — ` : ''}
                  {p.payload?.amount !== undefined ? `₹${Number(p.payload.amount).toLocaleString('en-IN')}` : JSON.stringify(p.payload)}
                </p>
                {p.payload?.notes && (
                  <p className="text-xs text-gray-600">{p.payload.notes}</p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  disabled={busyId === p.id}
                  onClick={() => handleApprove(p.id)}
                >
                  <CheckCircle2 className="w-4 h-4 mr-1" /> Approve
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busyId === p.id}
                  onClick={() => handleReject(p.id)}
                >
                  <XCircle className="w-4 h-4 mr-1" /> Reject
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
};
