import { Users, AlertTriangle, TrendingUp, IndianRupee, ShieldAlert } from "lucide-react";
import { formatRupees } from "../utils";

export default function LedgerTab({ customers, transactions }: any) {
  const totalDue = customers.reduce((sum: number, c: any) => sum + (c.balance || 0), 0);
  const highRisk = customers.filter((c: any) => c.balance > 5000);

  return (
    <div className="h-full overflow-hidden flex flex-col p-4 bg-slate-50 gap-4">
      {/* Insights Row */}
      <div className="grid grid-cols-3 gap-4 shrink-0">
        <div className="bg-white p-4 rounded-3xl border border-rose-100 flex flex-col shadow-sm">
          <div className="flex items-center gap-2 text-rose-600 mb-2">
            <ShieldAlert className="w-5 h-5" />
            <span className="font-bold text-sm uppercase tracking-wider">High Risk</span>
          </div>
          <span className="text-3xl font-black text-slate-900">{highRisk.length}</span>
          <span className="text-xs text-slate-500 mt-1">Customers &gt; ₹5000</span>
        </div>
        <div className="bg-white p-4 rounded-3xl border border-indigo-100 flex flex-col shadow-sm">
          <div className="flex items-center gap-2 text-indigo-600 mb-2">
            <IndianRupee className="w-5 h-5" />
            <span className="font-bold text-sm uppercase tracking-wider">Total Due</span>
          </div>
          <span className="text-3xl font-black text-slate-900">{formatRupees(totalDue)}</span>
          <span className="text-xs text-slate-500 mt-1">Pending Collection</span>
        </div>
        <div className="bg-gradient-to-br from-emerald-500 to-emerald-600 p-4 rounded-3xl text-white flex flex-col shadow-sm shadow-emerald-500/20">
          <div className="flex items-center gap-2 text-emerald-100 mb-2">
            <TrendingUp className="w-5 h-5" />
            <span className="font-bold text-sm uppercase tracking-wider">Collection</span>
          </div>
          <span className="text-3xl font-black">Run AI</span>
          <span className="text-xs text-emerald-100 mt-1">Auto-send reminders</span>
        </div>
      </div>

      {/* Customers List */}
      <div className="flex-1 bg-white rounded-3xl border border-slate-100 overflow-hidden flex flex-col">
        <div className="p-4 border-b border-slate-100 bg-slate-50/50 flex justify-between items-center">
          <h3 className="font-bold text-slate-800">Customer Dues</h3>
          <input type="text" placeholder="Search..." className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm" />
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {customers.sort((a:any, b:any) => b.balance - a.balance).map((c: any) => (
            <div key={c.id} className="flex justify-between items-center p-3 rounded-2xl hover:bg-slate-50 border border-transparent hover:border-slate-100 transition-colors">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-indigo-100 text-indigo-600 flex items-center justify-center font-bold">
                  {c.name.charAt(0)}
                </div>
                <div>
                  <p className="font-bold text-slate-800">{c.name}</p>
                  <p className="text-xs text-slate-500">{c.phone || "No phone"}</p>
                </div>
              </div>
              <div className="text-right">
                <p className={`font-black ${c.balance > 0 ? "text-rose-600" : "text-emerald-600"}`}>
                  {formatRupees(Math.abs(c.balance))} {c.balance > 0 ? "Due" : "Adv"}
                </p>
                {c.balance > 5000 && <span className="text-[9px] font-bold text-rose-500 bg-rose-50 px-2 py-0.5 rounded-full">RISK</span>}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}