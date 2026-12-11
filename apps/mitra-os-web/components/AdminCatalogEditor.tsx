import React, { useState, useEffect, useCallback } from "react";
import {
  Save,
  RefreshCw,
  History,
  CheckCircle2,
  AlertCircle,
  Tag,
  Type,
  ShieldCheck,
} from "lucide-react";
import { auth } from "../firebase";
import {
  BrandCopyCatalogData,
  CatalogPlan,
  PlansCatalogData,
  clearCatalogClientCache,
  getCatalogApiBaseUrl,
} from "../lib/catalogClient";
import { useCatalog } from "../hooks/useCatalog";
import { Card } from "./ui/Card";
import { Button } from "./ui/Button";

interface AuditLogEntry {
  id: string;
  configKey: string;
  previousVersion: number;
  newVersion: number;
  actorId: string;
  actorEmail?: string;
  actorRole: string;
  summary: string;
  createdAt: string;
}

export const AdminCatalogEditor: React.FC = () => {
  const { snapshot, refresh } = useCatalog();
  const [plansDraft, setPlansDraft] = useState<PlansCatalogData>(() =>
    JSON.parse(JSON.stringify(snapshot.plans))
  );
  const [brandDraft, setBrandDraft] = useState<BrandCopyCatalogData>(() =>
    JSON.parse(JSON.stringify(snapshot.brandCopy))
  );
  const [summary, setSummary] = useState("");
  const [saving, setSaving] = useState(false);
  const [invalidating, setInvalidating] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [activeSection, setActiveSection] = useState<"plans" | "brand" | "audit">("plans");

  useEffect(() => {
    setPlansDraft(JSON.parse(JSON.stringify(snapshot.plans)));
    setBrandDraft(JSON.parse(JSON.stringify(snapshot.brandCopy)));
  }, [snapshot.plansVersion, snapshot.brandCopyVersion]);

  const getAdminHeaders = useCallback(async (): Promise<Record<string, string>> => {
    let token = "superadmin-session";
    let actorId = "usr_superadmin";
    let actorEmail = "admin@dukaanmitra.in";

    if (auth.currentUser) {
      try {
        token = await auth.currentUser.getIdToken();
        actorId = auth.currentUser.uid;
        actorEmail = auth.currentUser.email || actorEmail;
      } catch {
        // fallback to demo token if Firebase token unavailable
      }
    }

    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "X-Admin-Role": "superadmin",
      "X-Admin-Id": actorId,
      "X-Admin-Email": actorEmail,
    };
  }, []);

  const loadAuditLogs = useCallback(async () => {
    try {
      const baseUrl = getCatalogApiBaseUrl();
      const headers = await getAdminHeaders();
      const res = await fetch(`${baseUrl}/api/catalog/audit-logs?limit=25`, { headers });
      if (!res.ok) return;
      const body = await res.json();
      if (body?.success && Array.isArray(body.logs)) {
        setAuditLogs(body.logs);
      }
    } catch {
      // ignore when core-engine offline
    }
  }, [getAdminHeaders]);

  useEffect(() => {
    loadAuditLogs();
  }, [loadAuditLogs]);

  const updatePlanField = <K extends keyof CatalogPlan>(
    index: number,
    field: K,
    value: CatalogPlan[K]
  ) => {
    setPlansDraft((prev) => {
      const next = JSON.parse(JSON.stringify(prev)) as PlansCatalogData;
      const plan = next.plans[index];
      plan[field] = value;
      if (field === "priceInr" && typeof value === "number") {
        if (plan.isFree) {
          plan.priceLabel = "Free Forever";
          plan.shortLabel = "Free";
        } else {
          plan.priceLabel = `₹${value}/mo`;
          plan.shortLabel = `₹${value}/mo`;
          plan.ctaLabel = `Pay ₹${value}`;
        }
      }
      return next;
    });
  };

  const handleSavePlans = async () => {
    setStatusMsg(null);
    // Client-side guardrail matching backend schema
    for (const plan of plansDraft.plans) {
      if (!plan.isFree && (!Number.isInteger(plan.priceInr) || plan.priceInr <= 0)) {
        setStatusMsg({
          type: "error",
          text: `Paid plan "${plan.name}" must have a positive whole-number INR price.`,
        });
        return;
      }
      if (plan.isFree && plan.priceInr !== 0) {
        setStatusMsg({
          type: "error",
          text: `Free plan "${plan.name}" must have INR price set to 0.`,
        });
        return;
      }
    }

    setSaving(true);
    try {
      const baseUrl = getCatalogApiBaseUrl();
      const headers = await getAdminHeaders();
      const res = await fetch(`${baseUrl}/api/catalog/plans`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          data: plansDraft,
          summary: summary.trim() || "Updated live INR plans catalog",
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body?.error || "Failed to update plans catalog");
      }
      clearCatalogClientCache();
      await refresh(true);
      await loadAuditLogs();
      setSummary("");
      setStatusMsg({
        type: "success",
        text: `Published plans catalog v${body.version} and invalidated caches.`,
      });
    } catch (err: any) {
      setStatusMsg({ type: "error", text: err?.message || "Failed to save plans." });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveBrandCopy = async () => {
    setStatusMsg(null);
    setSaving(true);
    try {
      const baseUrl = getCatalogApiBaseUrl();
      const headers = await getAdminHeaders();
      const res = await fetch(`${baseUrl}/api/catalog/brand-copy`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          data: brandDraft,
          summary: summary.trim() || "Updated brand metadata and merchant copy",
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body?.error || "Failed to update brand copy catalog");
      }
      clearCatalogClientCache();
      await refresh(true);
      await loadAuditLogs();
      setSummary("");
      setStatusMsg({
        type: "success",
        text: `Published brand & copy catalog v${body.version} and invalidated caches.`,
      });
    } catch (err: any) {
      setStatusMsg({ type: "error", text: err?.message || "Failed to save brand copy." });
    } finally {
      setSaving(false);
    }
  };

  const handleInvalidateCache = async () => {
    setInvalidating(true);
    setStatusMsg(null);
    try {
      const baseUrl = getCatalogApiBaseUrl();
      const headers = await getAdminHeaders();
      const res = await fetch(`${baseUrl}/api/catalog/cache/invalidate`, {
        method: "POST",
        headers,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || "Cache invalidation failed");
      }
      clearCatalogClientCache();
      await refresh(true);
      setStatusMsg({
        type: "success",
        text: "Catalog cache invalidated across server and storefront clients.",
      });
    } catch (err: any) {
      setStatusMsg({ type: "error", text: err?.message || "Cache invalidation failed." });
    } finally {
      setInvalidating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
        <div>
          <div className="flex items-center gap-2 text-indigo-600 text-xs font-black uppercase tracking-widest mb-1">
            <ShieldCheck size={14} /> SuperAdmin Runtime Config
          </div>
          <h2 className="text-2xl font-black text-slate-900">
            Live Pricing & Brand Copy Catalog
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Plans v{snapshot.plansVersion} • Brand Copy v{snapshot.brandCopyVersion} • Source:{" "}
            <span className="font-bold uppercase">{snapshot.source}</span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={handleInvalidateCache}
            disabled={invalidating}
            className="text-xs font-bold"
          >
            <RefreshCw size={14} className={invalidating ? "animate-spin mr-1.5" : "mr-1.5"} />
            Invalidate Cache
          </Button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`p-4 rounded-2xl border flex items-center gap-3 text-sm font-semibold ${
            statusMsg.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-red-50 border-red-200 text-red-800"
          }`}
        >
          {statusMsg.type === "success" ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => setActiveSection("plans")}
          className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 ${
            activeSection === "plans"
              ? "bg-indigo-600 text-white"
              : "bg-white text-slate-600 border border-slate-200"
          }`}
        >
          <Tag size={14} /> Pricing Plans (INR)
        </button>
        <button
          type="button"
          onClick={() => setActiveSection("brand")}
          className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 ${
            activeSection === "brand"
              ? "bg-indigo-600 text-white"
              : "bg-white text-slate-600 border border-slate-200"
          }`}
        >
          <Type size={14} /> Brand & Copy
        </button>
        <button
          type="button"
          onClick={() => {
            setActiveSection("audit");
            loadAuditLogs();
          }}
          className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 ${
            activeSection === "audit"
              ? "bg-indigo-600 text-white"
              : "bg-white text-slate-600 border border-slate-200"
          }`}
        >
          <History size={14} /> Audit Logs ({auditLogs.length})
        </button>
      </div>

      {activeSection === "plans" && (
        <Card className="p-6 space-y-6 bg-white border border-slate-200 rounded-3xl">
          <div className="grid md:grid-cols-3 gap-6">
            {plansDraft.plans.map((plan, idx) => (
              <div
                key={plan.id}
                className="p-5 rounded-2xl border border-slate-200 bg-slate-50 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-black uppercase tracking-widest text-indigo-600">
                    {plan.id}
                  </span>
                  <span className="text-[10px] font-bold uppercase text-slate-500">
                    {plan.isFree ? "Free Tier" : "Paid INR"}
                  </span>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Plan Name</label>
                  <input
                    type="text"
                    value={plan.name}
                    onChange={(e) => updatePlanField(idx, "name", e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Price (INR)
                    </label>
                    <input
                      type="number"
                      min={plan.isFree ? 0 : 1}
                      disabled={plan.isFree}
                      value={plan.priceInr}
                      onChange={(e) =>
                        updatePlanField(idx, "priceInr", parseInt(e.target.value || "0", 10))
                      }
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Trial Days
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={90}
                      value={plan.trialDays}
                      onChange={(e) =>
                        updatePlanField(idx, "trialDays", parseInt(e.target.value || "0", 10))
                      }
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Description
                  </label>
                  <textarea
                    rows={2}
                    value={plan.description}
                    onChange={(e) => updatePlanField(idx, "description", e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="grid md:grid-cols-2 gap-4 pt-2 border-t border-slate-200">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Trial Policy Summary (English)
              </label>
              <textarea
                rows={2}
                value={plansDraft.trialPolicy.summaryEn}
                onChange={(e) =>
                  setPlansDraft((prev) => ({
                    ...prev,
                    trialPolicy: { ...prev.trialPolicy, summaryEn: e.target.value },
                  }))
                }
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Trial Policy Summary (Hinglish)
              </label>
              <textarea
                rows={2}
                value={plansDraft.trialPolicy.summaryHinglish}
                onChange={(e) =>
                  setPlansDraft((prev) => ({
                    ...prev,
                    trialPolicy: { ...prev.trialPolicy, summaryHinglish: e.target.value },
                  }))
                }
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-200">
            <input
              type="text"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="Audit note (e.g., Updated festive trial policy)"
              className="flex-1 min-w-[240px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
            />
            <Button onClick={handleSavePlans} disabled={saving} className="bg-indigo-600 text-white">
              <Save size={14} className="mr-1.5" />
              {saving ? "Publishing..." : "Publish Plans Update"}
            </Button>
          </div>
        </Card>
      )}

      {activeSection === "brand" && (
        <Card className="p-6 space-y-5 bg-white border border-slate-200 rounded-3xl">
          <div className="grid md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Monogram</label>
              <input
                type="text"
                maxLength={4}
                value={brandDraft.brand.monogram}
                onChange={(e) =>
                  setBrandDraft((prev) => ({
                    ...prev,
                    brand: { ...prev.brand, monogram: e.target.value },
                  }))
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Wordmark</label>
              <input
                type="text"
                value={brandDraft.brand.wordmark}
                onChange={(e) =>
                  setBrandDraft((prev) => ({
                    ...prev,
                    brand: { ...prev.brand, wordmark: e.target.value },
                  }))
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Domain</label>
              <input
                type="text"
                value={brandDraft.brand.domain}
                onChange={(e) =>
                  setBrandDraft((prev) => ({
                    ...prev,
                    brand: { ...prev.brand, domain: e.target.value },
                  }))
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">Footer Copyright</label>
            <input
              type="text"
              value={brandDraft.brand.footerCopyright}
              onChange={(e) =>
                setBrandDraft((prev) => ({
                  ...prev,
                  brand: { ...prev.brand, footerCopyright: e.target.value },
                }))
              }
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-200">
            <input
              type="text"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="Audit note (e.g., Updated brand footer copy)"
              className="flex-1 min-w-[240px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
            />
            <Button
              onClick={handleSaveBrandCopy}
              disabled={saving}
              className="bg-indigo-600 text-white"
            >
              <Save size={14} className="mr-1.5" />
              {saving ? "Publishing..." : "Publish Brand & Copy"}
            </Button>
          </div>
        </Card>
      )}

      {activeSection === "audit" && (
        <Card className="p-6 bg-white border border-slate-200 rounded-3xl">
          <h3 className="text-sm font-black uppercase tracking-wider text-slate-700 mb-4">
            Recent Catalog Audit Trail
          </h3>
          {auditLogs.length === 0 ? (
            <p className="text-xs text-slate-500">
              No catalog changes recorded yet in this session.
            </p>
          ) : (
            <div className="space-y-3">
              {auditLogs.map((log) => (
                <div
                  key={log.id}
                  className="p-4 rounded-2xl border border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <p className="text-sm font-bold text-slate-900">{log.summary}</p>
                    <p className="text-xs text-slate-500">
                      {log.configKey} • v{log.previousVersion} → v{log.newVersion} • by{" "}
                      {log.actorEmail || log.actorId}
                    </p>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400">
                    {new Date(log.createdAt).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </div>
  );
};
