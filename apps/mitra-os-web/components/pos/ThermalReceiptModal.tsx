import React from "react";
import { Printer, FileDown, Send, X, CheckCircle2 } from "lucide-react";
import { CompletedInvoice } from "../../services/posService";

interface ThermalReceiptModalProps {
  invoice: CompletedInvoice | null;
  onClose: () => void;
}

export const ThermalReceiptModal: React.FC<ThermalReceiptModalProps> = ({
  invoice,
  onClose,
}) => {
  if (!invoice) return null;

  const formattedDate = new Date(invoice.createdAt).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const handlePrint = () => {
    window.print();
  };

  const handleDownloadPdf = () => {
    const link = document.createElement("a");
    link.href = invoice.pdfUrl;
    link.download = `GST-Invoice-${invoice.invoiceNumber.replace(/[^a-zA-Z0-9-_]/g, "_")}.pdf`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleShareWhatsApp = () => {
    const cleanPhone = (invoice.customerPhone || "").replace(/[^\d]/g, "");
    const url = cleanPhone
      ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(invoice.whatsappSlip)}`
      : `https://wa.me/?text=${encodeURIComponent(invoice.whatsappSlip)}`;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 print:static print:bg-white print:p-0"
      role="dialog"
      aria-modal="true"
      aria-label="80mm Thermal GST Receipt"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full overflow-hidden print:shadow-none print:border-none print:max-w-none print:rounded-none">
        {/* Modal Header (hidden in print) */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 bg-slate-50 print:hidden">
          <div className="flex items-center gap-2 text-emerald-700">
            <CheckCircle2 className="w-5 h-5" />
            <span className="font-semibold text-sm">
              Sale Completed • #{invoice.invoiceNumber}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 transition-colors"
            aria-label="Close receipt modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 80mm Thermal Paper Preview */}
        <div className="p-5 max-h-[65vh] overflow-y-auto bg-slate-100/70 flex justify-center print:p-0 print:bg-white print:max-h-none print:overflow-visible">
          <div
            id="thermal-receipt-80mm"
            className="thermal-receipt-80mm w-[302px] bg-white border border-dashed border-slate-300 p-4 font-mono text-[11px] leading-snug text-slate-900 shadow-xs print:w-[80mm] print:border-none print:shadow-none print:p-2"
          >
            <div className="text-center border-b border-dashed border-slate-400 pb-2 mb-2">
              <p className="font-bold text-xs uppercase tracking-wide">
                {invoice.storeName}
              </p>
              {invoice.storeGstin && (
                <p className="text-[11px]">GSTIN: {invoice.storeGstin}</p>
              )}
              <p className="text-[11px] font-semibold mt-0.5">TAX INVOICE (80mm)</p>
            </div>

            <div className="space-y-0.5 border-b border-dashed border-slate-400 pb-2 mb-2 text-[11px]">
              <div className="flex justify-between">
                <span>Inv No:</span>
                <span className="font-bold">{invoice.invoiceNumber}</span>
              </div>
              <div className="flex justify-between">
                <span>Date:</span>
                <span>{formattedDate}</span>
              </div>
              <div className="flex justify-between">
                <span>Customer:</span>
                <span>
                  {invoice.customerName ||
                    invoice.customerPhone ||
                    "Walk-in Cash"}
                </span>
              </div>
              {invoice.customerGstin && (
                <div className="flex justify-between">
                  <span>Buyer GSTIN:</span>
                  <span>{invoice.customerGstin}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span>Payment:</span>
                <span className="font-bold">{invoice.paymentMode}</span>
              </div>
            </div>

            {/* Items */}
            <div className="border-b border-dashed border-slate-400 pb-2 mb-2">
              <div className="flex justify-between font-bold border-b border-slate-300 pb-1 mb-1 text-[11px]">
                <span className="w-[46%]">Item / HSN</span>
                <span className="w-[14%] text-right">Qty</span>
                <span className="w-[18%] text-right">Rate</span>
                <span className="w-[22%] text-right">Amt</span>
              </div>
              <div className="space-y-1.5">
                {invoice.gst.items.map((item, idx) => (
                  <div key={`${item.sku}-${idx}`}>
                    <div className="flex justify-between">
                      <span className="w-[46%] truncate font-semibold">
                        {item.name}
                      </span>
                      <span className="w-[14%] text-right">{item.quantity}</span>
                      <span className="w-[18%] text-right">
                        {item.unitPrice.toFixed(0)}
                      </span>
                      <span className="w-[22%] text-right font-semibold">
                        ₹{item.lineTotal.toFixed(2)}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600">
                      HSN {item.hsn} • GST {item.taxRate}% (Taxable ₹
                      {item.taxableValue.toFixed(2)})
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* GST Totals */}
            <div className="space-y-1 border-b border-dashed border-slate-400 pb-2 mb-2 text-[11px]">
              <div className="flex justify-between">
                <span>Taxable Value</span>
                <span>₹{invoice.gst.subtotal.toFixed(2)}</span>
              </div>
              {invoice.isInterState ? (
                <div className="flex justify-between">
                  <span>IGST</span>
                  <span>₹{invoice.gst.igstAmount.toFixed(2)}</span>
                </div>
              ) : (
                <>
                  <div className="flex justify-between">
                    <span>CGST</span>
                    <span>₹{invoice.gst.cgstAmount.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>SGST</span>
                    <span>₹{invoice.gst.sgstAmount.toFixed(2)}</span>
                  </div>
                </>
              )}
              <div className="flex justify-between font-bold text-xs pt-1 border-t border-slate-300">
                <span>GRAND TOTAL</span>
                <span>₹{invoice.gst.grandTotal.toFixed(2)}</span>
              </div>
            </div>

            <div className="text-center text-[11px] text-slate-600 space-y-0.5">
              <p className="font-semibold text-slate-800">
                Thank you for shopping with us!
              </p>
              <p>Powered by DukaanMitra Digital Munim</p>
            </div>
          </div>
        </div>

        {/* Actions (hidden in print) */}
        <div className="p-4 border-t border-slate-200 bg-white space-y-2.5 print:hidden">
          <button
            type="button"
            onClick={handlePrint}
            className="w-full py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
          >
            <Printer className="w-4 h-4" />
            <span>Print Thermal (80mm)</span>
          </button>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleDownloadPdf}
              className="py-2 px-3 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 font-medium text-xs flex items-center justify-center gap-1.5 transition-colors"
            >
              <FileDown className="w-4 h-4" />
              <span>Download A4 PDF</span>
            </button>
            <button
              type="button"
              onClick={handleShareWhatsApp}
              className="py-2 px-3 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 font-medium text-xs flex items-center justify-center gap-1.5 transition-colors"
            >
              <Send className="w-4 h-4" />
              <span>Send WhatsApp</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
