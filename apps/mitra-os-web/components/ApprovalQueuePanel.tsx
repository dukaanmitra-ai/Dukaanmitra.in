import React, { useState, useEffect, useMemo, useCallback } from "react";
import { RefreshCw, CheckCircle2, XCircle, AlertTriangle, Clock } from "lucide-react";

export interface ApprovalTransition {
  id: string;
  from_status: string | null;
  to_status: string;
  actor_id: string;
  actor_role: string;
  notes?: string | null;
  created_at: string;
}

export interface ApprovalProposal {
  id: string;
  business_id: string;
  store_name: string;
  actor_id: string;
  requester_name: string;
  action_type: string;
  source_system: string;
  required_tier: string;
  payload: Record<string, unknown>;
  status: "pending_approval" | "approved" | "rejected" | "expired";
  expires_at: string;
  created_at: string;
  resolved_at?: string | null;
  resolved_by?: string | null;
  decision_notes?: string | null;
  transitions: ApprovalTransition[];
}

export type ApprovalDomainFilter = "all" | "khata" | "stock" | "sandbox" | "website";
export type ApprovalStatusFilter = "pending_approval" | "approved" | "rejected" | "expired" | "all";

interface ApprovalQueuePanelProps {
  apiBaseUrl?: string;
  authToken?: string;
  onPendingCountChange?: (count: number) => void;
}

const DOMAIN_CHIPS: Array<{ id: ApprovalDomainFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "khata", label: "Khata Ledger" },
  { id: "stock", label: "Stock Change" },
  { id: "sandbox", label: "Sandbox Agent" },
  { id: "website", label: "Website Launch" },
];

const TIER_LABELS: Record<string, string> = {
  super_admin: "Super Admin (Founder)",
  finance: "Finance (CA / Recon)",
  delivery_lead: "Delivery Lead (Ops)",
  sales_rep: "Sales Rep",
  client: "Client",
};

const SOURCE_LABELS: Record<string, string> = {
  whatsapp_ai: "WhatsApp AI",
  dukaan_in_next: "WhatsApp AI",
  inventory_agent: "Inventory Agent",
  mowglai_agent: "Mowglai Agent",
  agent_sandbox: "Agent Sandbox",
  proposal_engine: "Proposal Engine",
};

function createDemoProposals(): ApprovalProposal[] {
  const now = Date.now();
  return [
    {
      id: "prop_demo_khata_1",
      business_id: "dummy-1",
      store_name: "Ramesh Inventory Business",
      actor_id: "munim_ai_bot",
      requester_name: "Munim AI Bot",
      action_type: "ledger.debit",
      source_system: "whatsapp_ai",
      required_tier: "finance",
      status: "pending_approval",
      expires_at: new Date(now + 42 * 60 * 1000).toISOString(),
      created_at: new Date(now - 18 * 60 * 1000).toISOString(),
      payload: {
        action: "record_ledger_entry",
        action_title: "Khata Debit ₹12,500",
        customer_name: "Ramesh Singh",
        entry_type: "debit",
        amount: 12500,
        current_balance: 12000,
        new_balance: 24500,
      },
      transitions: [
        {
          id: "tr_demo_1",
          from_status: null,
          to_status: "pending_approval",
          actor_id: "munim_ai_bot",
          actor_role: "ai",
          notes: "Created by Munim AI (WhatsApp)",
          created_at: new Date(now - 18 * 60 * 1000).toISOString(),
        },
        {
          id: "tr_demo_2",
          from_status: "pending_approval",
          to_status: "pending_approval",
          actor_id: "proposal_engine",
          actor_role: "system",
          notes: "Routed to Finance tier for maker-checker review",
          created_at: new Date(now - 17 * 60 * 1000).toISOString(),
        },
      ],
    },
    {
      id: "prop_demo_stock_2",
      business_id: "dummy-2",
      store_name: "Suresh Supermart",
      actor_id: "inventory_agent",
      requester_name: "Inventory Agent",
      action_type: "stock_change",
      source_system: "inventory_agent",
      required_tier: "delivery_lead",
      status: "pending_approval",
      expires_at: new Date(now + 18 * 60 * 1000).toISOString(),
      created_at: new Date(now - 42 * 60 * 1000).toISOString(),
      payload: {
        product_id: "prod_atta_1",
        product_name: "Aashirvaad Atta",
        unit: "kg",
        current_quantity: 20,
        proposed_quantity: 70,
        delta: 50,
        reason: "AI command: Aashirvaad Atta stock 50 badhao",
      },
      transitions: [
        {
          id: "tr_demo_3",
          from_status: null,
          to_status: "pending_approval",
          actor_id: "inventory_agent",
          actor_role: "ai",
          notes: "Inventory Agent proposed stock change (+50 kg) for Aashirvaad Atta",
          created_at: new Date(now - 42 * 60 * 1000).toISOString(),
        },
      ],
    },
    {
      id: "prop_demo_website_3",
      business_id: "dummy-3",
      store_name: "Gupta General Store",
      actor_id: "mowglai_agent",
      requester_name: "Mowglai Agent",
      action_type: "website.launch_handover",
      source_system: "mowglai_agent",
      required_tier: "super_admin",
      status: "pending_approval",
      expires_at: new Date(now + 120 * 60 * 1000).toISOString(),
      created_at: new Date(now - 25 * 60 * 1000).toISOString(),
      payload: {
        project_id: "gupta_general_store_v1",
        business_name: "Gupta General Store",
        qa_score: "5/5",
        qa_passed: true,
        handover_url: "/api/v1/mowglai/preview/gupta_general_store_v1",
      },
      transitions: [
        {
          id: "tr_demo_4",
          from_status: null,
          to_status: "pending_approval",
          actor_id: "mowglai_agent",
          actor_role: "system",
          notes: "Website launch handover requested after 5/5 QA verification",
          created_at: new Date(now - 25 * 60 * 1000).toISOString(),
        },
      ],
    },
    {
      id: "prop_demo_sandbox_4",
      business_id: "dummy-4",
      store_name: "Sharma Daily Needs",
      actor_id: "sandbox_runner",
      requester_name: "Agent Sandbox",
      action_type: "sandbox.procurement",
      source_system: "agent_sandbox",
      required_tier: "super_admin",
      status: "pending_approval",
      expires_at: new Date(now + 55 * 60 * 1000).toISOString(),
      created_at: new Date(now - 5 * 60 * 1000).toISOString(),
      payload: {
        agent: "procurement",
        question: "Sandbox Refund Policy Run — issue ₹4,200 vendor refund credit",
        policy: {
          flagged_terms: ["refund"],
          reason: "Request contains sensitive action keywords: refund. Explicit human approval required.",
        },
      },
      transitions: [
        {
          id: "tr_demo_5",
          from_status: null,
          to_status: "pending_approval",
          actor_id: "sandbox_runner",
          actor_role: "ai",
          notes: "Blocked by sandbox policy gate; routed to Super Admin tier",
          created_at: new Date(now - 5 * 60 * 1000).toISOString(),
        },
      ],
    },
  ];
}

function getProposalDomain(p: ApprovalProposal): ApprovalDomainFilter {
  if (p.action_type.startsWith("ledger.") || p.action_type === "ADD_LEDGER_ENTRY" || p.source_system === "whatsapp_ai" || p.source_system === "dukaan_in_next") {
    return "khata";
  }
  if (p.action_type === "stock_change" || p.action_type.startsWith("inventory.") || p.source_system === "inventory_agent") {
    return "stock";
  }
  if (p.action_type.startsWith("sandbox.") || p.source_system === "agent_sandbox") {
    return "sandbox";
  }
  if (p.action_type === "website.launch_handover" || p.action_type.startsWith("mowglai.") || p.source_system === "mowglai_agent") {
    return "website";
  }
  return "all";
}

function formatRequestTitle(p: ApprovalProposal): { short: string; full: string } {
  const payload = p.payload || {};
  if (p.action_type.startsWith("ledger.") || p.action_type === "ADD_LEDGER_ENTRY") {
    const amount = Number(payload.amount ?? 0);
    const entryType = payload.entry_type === "credit" ? "Credit" : "Debit";
    const customer = String(payload.customer_name || "Customer");
    const short = `Khata ${entryType} ₹${amount.toLocaleString("en-IN")}`;
    return { short, full: `${short} — ${customer}` };
  }
  if (p.action_type === "stock_change" || p.action_type.startsWith("inventory.")) {
    const delta = Number(payload.delta ?? 0);
    const sign = delta >= 0 ? "+" : "";
    const unit = String(payload.unit || "pcs");
    const name = String(payload.product_name || "Product");
    const short = `Stock ${sign}${delta} ${unit}`;
    return { short, full: `${short} — ${name}` };
  }
  if (p.action_type === "website.launch_handover" || p.action_type.startsWith("mowglai.")) {
    return { short: "Website Launch Handover", full: "Website Launch Handover" };
  }
  if (p.action_type.startsWith("sandbox.")) {
    const q = String(payload.question || "Sandbox Policy Run");
    const short = q.length > 34 ? `${q.slice(0, 34)}…` : q;
    return { short, full: short };
  }
  return { short: p.action_type, full: p.action_type };
}

function formatTimeRemaining(expiresAt: string, status: string): string {
  if (status === "approved") return "Approved";
  if (status === "rejected") return "Rejected";
  if (status === "expired") return "Expired";
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  if (Number.isNaN(diffMs) || diffMs <= 0) return "Expired";
  const mins = Math.max(1, Math.round(diffMs / 60000));
  if (mins >= 60) {
    const hrs = Math.round(mins / 60);
    return `${hrs}h left`;
  }
  return `${mins}m left`;
}

function formatClock(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  return dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export const ApprovalQueuePanel: React.FC<ApprovalQueuePanelProps> = ({
  apiBaseUrl,
  authToken,
  onPendingCountChange,
}) => {
  const [proposals, setProposals] = useState<ApprovalProposal[]>(() => createDemoProposals());
  const [statusFilter, setStatusFilter] = useState<ApprovalStatusFilter>("pending_approval");
  const [domainFilter, setDomainFilter] = useState<ApprovalDomainFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [decisionNote, setDecisionNote] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(null);
  const [isLiveMode, setIsLiveMode] = useState(false);

  const resolvedApiUrl = useMemo(() => {
    const envUrl =
      apiBaseUrl ??
      (typeof import.meta !== "undefined" && import.meta.env
        ? (import.meta.env.VITE_AI_SERVICES_URL as string | undefined)
        : undefined) ??
      "";
    return envUrl.replace(/\/$/, "");
  }, [apiBaseUrl]);

  const resolvedToken = useMemo(() => {
    if (authToken) return authToken;
    if (typeof window !== "undefined") {
      return window.localStorage.getItem("dukaanmitra_ai_token") || "";
    }
    return "";
  }, [authToken]);

  const fetchProposals = useCallback(async () => {
    if (!resolvedApiUrl || !resolvedToken) {
      setIsLiveMode(false);
      return;
    }
    setIsLoading(true);
    try {
      const params = new URLSearchParams({
        status: statusFilter,
        domain: domainFilter,
      });
      const resp = await fetch(`${resolvedApiUrl}/api/v1/ai/proposals?${params.toString()}`, {
        headers: {
          Authorization: `Bearer ${resolvedToken}`,
        },
      });
      if (!resp.ok) {
        throw new Error(`Proposal queue returned HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as {
        proposals?: ApprovalProposal[];
        pending_count?: number;
      };
      const items = Array.isArray(data.proposals) ? data.proposals : [];
      setProposals(items);
      setIsLiveMode(true);
      if (typeof data.pending_count === "number") {
        onPendingCountChange?.(data.pending_count);
      }
    } catch {
      setIsLiveMode(false);
    } finally {
      setIsLoading(false);
    }
  }, [resolvedApiUrl, resolvedToken, statusFilter, domainFilter, onPendingCountChange]);

  useEffect(() => {
    void fetchProposals();
  }, [fetchProposals]);

  const pendingCount = useMemo(
    () => proposals.filter((p) => p.status === "pending_approval").length,
    [proposals],
  );

  useEffect(() => {
    if (!isLiveMode) {
      onPendingCountChange?.(pendingCount);
    }
  }, [isLiveMode, pendingCount, onPendingCountChange]);

  const filteredProposals = useMemo(() => {
    return proposals.filter((p) => {
      if (statusFilter !== "all" && p.status !== statusFilter) return false;
      if (domainFilter !== "all" && getProposalDomain(p) !== domainFilter) return false;
      return true;
    });
  }, [proposals, statusFilter, domainFilter]);

  const selectedProposal = useMemo(() => {
    if (!filteredProposals.length) return null;
    const found = filteredProposals.find((p) => p.id === selectedId);
    return found || filteredProposals[0];
  }, [filteredProposals, selectedId]);

  const handleDecision = async (decision: "approve" | "reject") => {
    if (!selectedProposal || isSubmitting) return;
    setIsSubmitting(true);
    setFeedback(null);

    const noteText =
      decisionNote.trim() ||
      (decision === "approve" ? "Approved from Studio OS queue" : "Rejected from Studio OS queue");

    try {
      if (isLiveMode && resolvedApiUrl && resolvedToken) {
        const resp = await fetch(
          `${resolvedApiUrl}/api/v1/ai/proposals/${encodeURIComponent(selectedProposal.id)}/${decision}`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${resolvedToken}`,
            },
            body: JSON.stringify({
              decision_notes: noteText,
              reason: noteText,
            }),
          },
        );
        const body = (await resp.json().catch(() => ({}))) as { detail?: string; message?: string };
        if (!resp.ok) {
          setFeedback({
            type: "error",
            message: body.detail || body.message || `Action blocked (HTTP ${resp.status})`,
          });
          await fetchProposals();
          return;
        }
        setDecisionNote("");
        setFeedback({
          type: "success",
          message:
            decision === "approve"
              ? "Proposal approved, executed, and audit transition logged."
              : "Proposal rejected without execution and audit transition logged.",
        });
        await fetchProposals();
      } else {
        const nowIso = new Date().toISOString();
        const nextStatus = decision === "approve" ? "approved" : "rejected";
        const newTransition: ApprovalTransition = {
          id: `tr_local_${Date.now()}`,
          from_status: selectedProposal.status,
          to_status: nextStatus,
          actor_id: "super_admin",
          actor_role: "super_admin",
          notes: noteText,
          created_at: nowIso,
        };
        setProposals((prev) =>
          prev.map((item) =>
            item.id === selectedProposal.id
              ? {
                  ...item,
                  status: nextStatus,
                  resolved_by: "super_admin",
                  resolved_at: nowIso,
                  decision_notes: noteText,
                  transitions: [...item.transitions, newTransition],
                }
              : item,
          ),
        );
        setDecisionNote("");
        setFeedback({
          type: "success",
          message:
            decision === "approve"
              ? "Proposal approved, executed, and audit transition logged."
              : "Proposal rejected without execution and audit transition logged.",
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderStatusPill = (status: ApprovalProposal["status"]) => {
    if (status === "approved") {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-semibold">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
          Approved
        </span>
      );
    }
    if (status === "rejected") {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-800 text-xs font-semibold">
          <span className="w-1.5 h-1.5 rounded-full bg-rose-600" />
          Rejected
        </span>
      );
    }
    if (status === "expired") {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600 text-xs font-semibold">
          <span className="w-1.5 h-1.5 rounded-full bg-slate-500" />
          Expired
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 text-xs font-semibold">
        <span className="w-1.5 h-1.5 rounded-full bg-amber-700" />
        Pending
      </span>
    );
  };

  const renderImpactBox = (proposal: ApprovalProposal) => {
    const payload = proposal.payload || {};
    const domain = getProposalDomain(proposal);

    if (domain === "khata") {
      const customer = String(payload.customer_name || "Customer");
      const amount = Number(payload.amount ?? 0);
      const currentBal = Number(payload.current_balance ?? 0);
      const isCredit = payload.entry_type === "credit";
      const proposedBal =
        typeof payload.new_balance === "number"
          ? payload.new_balance
          : isCredit
            ? currentBal - amount
            : currentBal + amount;
      const sign = isCredit ? "-" : "+";
      return (
        <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
              Ledger Impact
            </span>
            <span className="text-xs text-slate-700">
              Customer: <strong className="font-semibold text-slate-900">{customer}</strong>
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-200/80">
            <div className="flex flex-col gap-0.5">
              <span className="text-xs text-slate-500">Current Balance</span>
              <span className="text-base font-bold text-slate-900 tabular-nums">
                ₹{currentBal.toLocaleString("en-IN")}
              </span>
            </div>
            <div className="flex flex-col gap-0.5">
              <span className="text-xs text-slate-500">Proposed Balance</span>
              <div className="flex items-baseline gap-1.5">
                <span className="text-base font-bold text-slate-900 tabular-nums">
                  ₹{proposedBal.toLocaleString("en-IN")}
                </span>
                <span className="text-xs font-semibold text-emerald-700 tabular-nums">
                  ({sign}₹{amount.toLocaleString("en-IN")})
                </span>
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (domain === "stock") {
      const product = String(payload.product_name || payload.product_id || "Item");
      const unit = String(payload.unit || "pcs");
      const currentQty = Number(payload.current_quantity ?? 0);
      const delta = Number(payload.delta ?? 0);
      const proposedQty = Number(payload.proposed_quantity ?? currentQty + delta);
      const sign = delta >= 0 ? "+" : "";
      return (
        <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
              Stock Impact
            </span>
            <span className="text-xs text-slate-700">
              Product: <strong className="font-semibold text-slate-900">{product}</strong>
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-200/80">
            <div className="flex flex-col gap-0.5">
              <span className="text-xs text-slate-500">Current Stock</span>
              <span className="text-base font-bold text-slate-900 tabular-nums">
                {currentQty} {unit}
              </span>
            </div>
            <div className="flex flex-col gap-0.5">
              <span className="text-xs text-slate-500">Proposed Stock</span>
              <div className="flex items-baseline gap-1.5">
                <span className="text-base font-bold text-slate-900 tabular-nums">
                  {proposedQty} {unit}
                </span>
                <span className="text-xs font-semibold text-emerald-700 tabular-nums">
                  ({sign}{delta} {unit})
                </span>
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (domain === "website") {
      return (
        <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
              Website Launch Handover
            </span>
            <span className="text-xs font-semibold text-emerald-700">
              QA Score: {String(payload.qa_score || "5/5")}
            </span>
          </div>
          <p className="text-xs text-slate-600">
            Project ID: <strong className="text-slate-900">{String(payload.project_id || "—")}</strong>
          </p>
          <p className="text-xs text-slate-600">
            Preview URL: <code className="text-indigo-700">{String(payload.handover_url || "—")}</code>
          </p>
        </div>
      );
    }

    const policyObj = (payload.policy as { reason?: string; flagged_terms?: string[] } | undefined) || {};
    return (
      <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
            Sandbox Policy Gate
          </span>
          <span className="text-xs font-semibold text-slate-700">
            Agent: {String(payload.agent || "sandbox")}
          </span>
        </div>
        <p className="text-xs text-slate-700">{String(payload.question || "Sensitive agent execution")}</p>
        {policyObj.reason && (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
            {policyObj.reason}
          </p>
        )}
      </div>
    );
  };

  return (
    <div className="grid grid-cols-12 gap-5 items-start" data-testid="approval-queue-workspace">
      {/* Left Panel: Queue Table (62% -> 7 cols) */}
      <section className="col-span-12 lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-sm flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200/80 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h2 className="text-lg font-bold text-slate-900">Pending Approvals</h2>
              <span
                className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 text-xs font-semibold tabular-nums"
                data-testid="approval-queue-pending-badge"
              >
                {pendingCount}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <label className="sr-only" htmlFor="approval-status-filter">
                Status Filter
              </label>
              <select
                id="approval-status-filter"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as ApprovalStatusFilter)}
                className="h-9 pl-3 pr-8 rounded-lg border border-slate-200 bg-white text-slate-800 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="pending_approval">Pending Approval</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
                <option value="expired">Expired</option>
                <option value="all">All Statuses</option>
              </select>
              <button
                type="button"
                onClick={() => void fetchProposals()}
                disabled={isLoading}
                className="h-9 w-9 rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-slate-900 flex items-center justify-center"
                aria-label="Refresh approval queue"
              >
                <RefreshCw size={14} className={isLoading ? "animate-spin" : ""} />
              </button>
            </div>
          </div>

          {/* Domain Filter Chips */}
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Domain Filters">
            {DOMAIN_CHIPS.map((chip) => {
              const active = domainFilter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setDomainFilter(chip.id)}
                  className={`px-3 py-1 rounded-full text-xs font-semibold transition-colors ${
                    active
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-50 text-slate-600 border border-slate-200 hover:text-slate-900"
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* High-Density Queue Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200/80 text-slate-500 text-[11px] font-semibold uppercase tracking-wider">
                <th className="py-2.5 px-4">Request</th>
                <th className="py-2.5 px-3">Store</th>
                <th className="py-2.5 px-3">Source</th>
                <th className="py-2.5 px-3">Required Tier</th>
                <th className="py-2.5 px-3">Expires</th>
                <th className="py-2.5 px-4 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredProposals.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 px-4 text-center text-slate-500 font-medium">
                    No approval requests match the selected filters.
                  </td>
                </tr>
              ) : (
                filteredProposals.map((item) => {
                  const isSelected = selectedProposal?.id === item.id;
                  const title = formatRequestTitle(item);
                  return (
                    <tr
                      key={item.id}
                      onClick={() => {
                        setSelectedId(item.id);
                        setFeedback(null);
                      }}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? "bg-indigo-50/70" : "hover:bg-slate-50"
                      }`}
                    >
                      <td className="py-3 px-4 font-semibold text-slate-900 tabular-nums">
                        {title.full}
                      </td>
                      <td className="py-3 px-3 text-slate-600">{item.store_name}</td>
                      <td className="py-3 px-3 text-slate-600">
                        {SOURCE_LABELS[item.source_system] || item.source_system}
                      </td>
                      <td className="py-3 px-3 text-slate-600">
                        {TIER_LABELS[item.required_tier] || item.required_tier}
                      </td>
                      <td className="py-3 px-3 text-amber-800 font-medium tabular-nums">
                        {formatTimeRemaining(item.expires_at, item.status)}
                      </td>
                      <td className="py-3 px-4 text-right">{renderStatusPill(item.status)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Right Panel: Docked Inspection Panel (38% -> 5 cols) */}
      <aside className="col-span-12 lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-sm flex flex-col overflow-hidden sticky top-6">
        {!selectedProposal ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Select a proposal from the queue to inspect details and audit trail.
          </div>
        ) : (
          <>
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900 tabular-nums">
                  {formatRequestTitle(selectedProposal).short}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {SOURCE_LABELS[selectedProposal.source_system] || selectedProposal.source_system} · Proposal Engine
                </p>
              </div>
              {selectedProposal.status === "pending_approval" ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-100 text-amber-900 text-xs font-semibold shrink-0 tabular-nums">
                  <Clock size={12} />
                  Expires in {formatTimeRemaining(selectedProposal.expires_at, selectedProposal.status).replace(" left", "")}
                </span>
              ) : (
                renderStatusPill(selectedProposal.status)
              )}
            </div>

            <div className="p-5 flex flex-col gap-5">
              {/* 3-Column Metadata Grid */}
              <div className="grid grid-cols-3 gap-3">
                <div className="flex flex-col gap-0.5">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase">Store</span>
                  <span className="text-xs font-semibold text-slate-900">{selectedProposal.store_name}</span>
                </div>
                <div className="flex flex-col gap-0.5">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase">Requester</span>
                  <span className="text-xs font-semibold text-slate-900">{selectedProposal.requester_name}</span>
                </div>
                <div className="flex flex-col gap-0.5">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase">Required Tier</span>
                  <span className="text-xs font-semibold text-slate-900">
                    {TIER_LABELS[selectedProposal.required_tier] || selectedProposal.required_tier}
                  </span>
                </div>
              </div>

              {/* Impact Comparison / Payload Box */}
              {renderImpactBox(selectedProposal)}

              {/* Feedback Banner */}
              {feedback && (
                <div
                  role="status"
                  className={`flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs font-medium border ${
                    feedback.type === "success"
                      ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                      : "bg-rose-50 text-rose-800 border-rose-200"
                  }`}
                >
                  {feedback.type === "success" ? (
                    <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                  )}
                  <span>{feedback.message}</span>
                </div>
              )}

              {/* Decision Note Input & Buttons */}
              {selectedProposal.status === "pending_approval" ? (
                <>
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="approval-decision-note"
                      className="text-xs font-semibold text-slate-800"
                    >
                      Decision Note
                    </label>
                    <textarea
                      id="approval-decision-note"
                      rows={2}
                      value={decisionNote}
                      onChange={(e) => setDecisionNote(e.target.value)}
                      placeholder="Add audit note for approval or rejection..."
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
                    />
                  </div>

                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void handleDecision("approve")}
                      className="flex-1 py-2.5 px-4 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50 transition-colors"
                    >
                      Approve &amp; Execute
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void handleDecision("reject")}
                      className="py-2.5 px-5 rounded-xl border border-rose-300 text-rose-700 bg-rose-50/70 text-sm font-semibold hover:bg-rose-100 disabled:opacity-50 transition-colors inline-flex items-center gap-1.5"
                    >
                      <XCircle size={15} />
                      Reject
                    </button>
                  </div>
                </>
              ) : (
                selectedProposal.decision_notes && (
                  <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs text-slate-700">
                    <span className="font-semibold text-slate-900">Decision Note: </span>
                    {selectedProposal.decision_notes}
                  </div>
                )
              )}

              {/* Audit Trail */}
              <div className="pt-4 border-t border-slate-200/80 flex flex-col gap-3">
                <h4 className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
                  Audit Trail
                </h4>
                <ul className="flex flex-col gap-2.5">
                  {selectedProposal.transitions.map((tr) => {
                    const dotColor =
                      tr.to_status === "approved"
                        ? "bg-emerald-600"
                        : tr.to_status === "rejected" || tr.to_status.startsWith("blocked")
                          ? "bg-rose-600"
                          : tr.from_status === null
                            ? "bg-indigo-600"
                            : "bg-slate-400";
                    return (
                      <li key={tr.id} className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5">
                          <span className={`w-2 h-2 rounded-full ${dotColor} mt-1.5 shrink-0`} />
                          <span className="text-xs text-slate-800">
                            {tr.notes || `Transitioned to ${tr.to_status} by ${tr.actor_role}`}
                          </span>
                        </div>
                        <span className="text-[11px] font-medium text-slate-500 tabular-nums shrink-0">
                          {formatClock(tr.created_at)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          </>
        )}
      </aside>
    </div>
  );
};
