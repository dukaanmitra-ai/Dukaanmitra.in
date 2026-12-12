import React, { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { AlertCircle, CheckCircle2, Download, Package } from "lucide-react";
import {
  generateMarketingContent,
  generateMarketingPoster,
} from "../../services/geminiService";
import { standeeOrderSchema } from "../../lib/leadSchemas";
import { cn } from "../../lib/utils";
import { buildUpiUri } from "../StoreDashboard";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { ErrorBanner } from "../ui/ErrorBanner";
import { Input } from "../ui/Input";
import { useStoreDashboard } from "./StoreDashboardContext";

export const MarketingQrModule: React.FC = () => {
  const { isDemoMode, store, storeId } = useStoreDashboard();

  const [marketingType, setMarketingType] = useState("Festival Greeting");
  const [marketingDetails, setMarketingDetails] = useState("");
  const [generatedContent, setGeneratedContent] = useState("");
  const [generatedPoster, setGeneratedPoster] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isPosterGenerating, setIsPosterGenerating] = useState(false);
  const [marketingError, setMarketingError] = useState<string | null>(null);
  const [marketingSavedMessage, setMarketingSavedMessage] = useState<
    string | null
  >(null);
  const [lastMarketingAction, setLastMarketingAction] = useState<
    "text" | "poster"
  >("text");

  const defaultShopName = useMemo(
    () =>
      store?.name?.replace(/\s*\(Live Demo\)\s*/i, "") ||
      "Sharma Kirana & General Store",
    [store?.name],
  );
  const [qrShopName, setQrShopName] = useState(defaultShopName);
  const [hasEditedQrShop, setHasEditedQrShop] = useState(false);
  const [qrUpi, setQrUpi] = useState("sharmakirana@upi");
  const [qrSvg, setQrSvg] = useState<string>("");
  const [qrError, setQrError] = useState<string | null>(null);
  const [qrFeedback, setQrFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [showAcrylicForm, setShowAcrylicForm] = useState(false);
  const [acrylicPhone, setAcrylicPhone] = useState("");
  const [isOrderingAcrylic, setIsOrderingAcrylic] = useState(false);

  useEffect(() => {
    if (!hasEditedQrShop && defaultShopName) {
      setQrShopName(defaultShopName);
    }
  }, [hasEditedQrShop, defaultShopName]);

  const upiUri = useMemo(
    () => (qrUpi.trim() ? buildUpiUri(qrUpi, qrShopName) : ""),
    [qrUpi, qrShopName],
  );

  useEffect(() => {
    let cancelled = false;
    if (!upiUri || !qrUpi.includes("@")) {
      setQrSvg("");
      setQrError(
        "Enter a valid UPI ID (e.g. shop@upi) to generate a scannable QR code.",
      );
      return;
    }

    setQrError(null);
    QRCode.toString(upiUri, {
      type: "svg",
      width: 192,
      margin: 1,
      errorCorrectionLevel: "M",
      color: {
        dark: "#0f172a",
        light: "#ffffff",
      },
    })
      .then((svg) => {
        if (!cancelled) {
          setQrSvg(svg);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQrError("Unable to generate QR code. Please check your UPI ID.");
          setQrSvg("");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [upiUri, qrUpi]);

  const handleDownloadStandeePdf = () => {
    setQrFeedback(null);
    if (!qrSvg) {
      setQrFeedback({
        type: "error",
        text: "Please enter a valid UPI ID before exporting the standee.",
      });
      return;
    }

    const safeShopName = qrShopName
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    const safeUpi = qrUpi
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

    const printableHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${safeShopName} - UPI QR Standee</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #f8fafc; }
    .standee { width: 340px; border: 8px solid #0f172a; border-radius: 36px; padding: 12px; background: #fff; }
    .card { background: #4f46e5; border-radius: 28px; padding: 32px 24px; text-align: center; color: #fff; }
    .brand { font-size: 28px; font-weight: 900; font-style: italic; margin: 0; }
    .sub { font-size: 10px; letter-spacing: 0.35em; text-transform: uppercase; opacity: 0.85; margin: 6px 0 24px; }
    .qr-box { background: #fff; border-radius: 20px; padding: 16px; display: inline-block; }
    .qr-box svg { width: 192px; height: 192px; display: block; }
    .shop { font-size: 20px; font-weight: 800; margin: 20px 0 8px; }
    .upi { display: inline-block; background: rgba(30, 27, 75, 0.5); padding: 6px 14px; border-radius: 999px; font-size: 12px; font-weight: 700; letter-spacing: 0.08em; }
  </style>
</head>
<body>
  <div class="standee">
    <div class="card">
      <h1 class="brand">DukaanMitra</h1>
      <p class="sub">Scan &amp; Pay with any UPI App</p>
      <div class="qr-box">${qrSvg}</div>
      <p class="shop">${safeShopName}</p>
      <div class="upi">${safeUpi}</div>
    </div>
  </div>
  <script>window.onload = function() { window.print(); };</script>
</body>
</html>`;

    const printWindow = window.open("", "_blank", "width=480,height=680");
    if (printWindow) {
      printWindow.document.open();
      printWindow.document.write(printableHtml);
      printWindow.document.close();
      setQrFeedback({
        type: "success",
        text: "Print-ready standee opened. Choose 'Save as PDF' in the print dialog.",
      });
      return;
    }

    const blob = new Blob([qrSvg], { type: "image/svg+xml;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = `${qrShopName.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "dukaanmitra"}-upi-qr.svg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(objectUrl);

    setQrFeedback({
      type: "success",
      text: "QR standee file downloaded (popups were blocked by your browser).",
    });
  };

  const handleOrderAcrylicSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setQrFeedback(null);

    const parsed = standeeOrderSchema.safeParse({
      shopName: qrShopName,
      upiId: qrUpi,
      phone: acrylicPhone,
      storeId: store?.id || storeId || "demo-mode",
    });

    if (!parsed.success) {
      setQrFeedback({
        type: "error",
        text:
          parsed.error.issues[0]?.message ||
          "Please provide a valid shop name, UPI ID, and 10-digit WhatsApp number.",
      });
      return;
    }

    setIsOrderingAcrylic(true);
    try {
      const response = await fetch("/api/standee-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const payload = await response.json().catch(() => ({}));

      if (response.status !== 201) {
        setQrFeedback({
          type: "error",
          text:
            payload.error ||
            "Unable to submit your acrylic standee order right now. Please try again.",
        });
        return;
      }

      setQrFeedback({
        type: "success",
        text:
          payload.message ||
          "Acrylic standee order request submitted! We will confirm delivery details on WhatsApp.",
      });
      setAcrylicPhone("");
      setShowAcrylicForm(false);
    } catch {
      setQrFeedback({
        type: "error",
        text: "Network error while submitting your acrylic standee request. Please try again.",
      });
    } finally {
      setIsOrderingAcrylic(false);
    }
  };

  const handleGenerateMarketing = async () => {
    setLastMarketingAction("text");
    setMarketingError(null);
    setIsGenerating(true);
    try {
      if (isDemoMode) {
        await new Promise((r) => setTimeout(r, 800));
        setGeneratedContent(
          `🎉 ${marketingType}! 🎉 ${marketingDetails || "20% off on all dairy items this Sunday!"} Jaldi aaiye ${qrShopName} mein. 🏃‍♂️💨`,
        );
      } else {
        const content = await generateMarketingContent(
          marketingType,
          marketingDetails,
        );
        setGeneratedContent(content);
      }
    } catch (error: unknown) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Unable to generate marketing copy. Please try again.";
      setMarketingError(message);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleGeneratePoster = async () => {
    setLastMarketingAction("poster");
    setMarketingError(null);
    setIsPosterGenerating(true);
    try {
      if (isDemoMode) {
        await new Promise((r) => setTimeout(r, 1000));
        setGeneratedPoster(
          "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA4MDAgMTIwMCI+PHJlY3Qgd2lkdGg9IjEwMCUiIGhlaWdodD0iMTAwJSIgZmlsbD0iI2ZmZiIvPjxwYXRoIGQ9Ik00MDAgMzAwQTEwMCAxMDAgMCAwIDEgNTAwIDQwMEExMDAgMTAwIDAgMCAxIDQwMCA1MDBBMTAwIDEwMCAwIDAgMSA1MDAgMzAwWiIgZmlsbD0iI2U1ZTdlYiIvPjx0ZXh0IHg9IjUwJSIgeT0iNTAlIiBkeT0iLjNlbSIgZmlsbD0iIzZiNzI4MCIgZm9udC1mYW1pbHk9IkFyaWFsIiBmb250LXNpemU9IjYwIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj5Qcm9tb3Rpb25hbCBQb3N0ZXI8L3RleHQ+PC9zdmc+",
        );
      } else {
        const poster = await generateMarketingPoster(
          `${marketingType}: ${marketingDetails}`,
        );
        setGeneratedPoster(poster);
      }
    } catch (error: unknown) {
      console.error("Poster gen failed", error);
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Unable to generate promotional poster. Please try again.";
      setMarketingError(message);
    } finally {
      setIsPosterGenerating(false);
    }
  };

  return (
    <div className="space-y-10 animate-in fade-in duration-500">
      {/* AI Creative Studio */}
      <div className="grid lg:grid-cols-2 gap-8">
        <Card className="p-8 space-y-6">
          <div className="space-y-2">
            <Card.Title className="text-2xl">AI Creative Studio</Card.Title>
            <Card.Description>
              Professional marketing assets for your shop, designed by Munim's
              visual engine.
            </Card.Description>
          </div>

          <div className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                "Festival Greeting",
                "New Stock Arrival",
                "Weekend Sale",
                "Loyalty Reward",
              ].map((type) => (
                <Button
                  key={type}
                  type="button"
                  onClick={() => setMarketingType(type)}
                  variant={marketingType === type ? "primary" : "outline"}
                  className="h-auto py-3.5"
                >
                  <span className="text-[10px] font-black uppercase tracking-widest text-center">
                    {type}
                  </span>
                </Button>
              ))}
            </div>

            <div className="space-y-2">
              <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-2">
                Campaign Details
              </label>
              <textarea
                value={marketingDetails}
                onChange={(e) => setMarketingDetails(e.target.value)}
                placeholder="e.g., 20% off on all dairy items this Sunday!"
                className="w-full bg-slate-50 border-2 border-slate-100 rounded-3xl p-5 h-28 font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div className="flex gap-4">
              <Button
                type="button"
                onClick={handleGenerateMarketing}
                isLoading={isGenerating}
                variant="secondary"
                className="flex-1"
              >
                {isGenerating ? "Drafting..." : "Write Text"}
              </Button>
              <Button
                type="button"
                onClick={handleGeneratePoster}
                isLoading={isPosterGenerating}
                variant="primary"
                className="flex-1"
              >
                {isPosterGenerating ? "Designing..." : "AI Poster"}
              </Button>
            </div>
          </div>
        </Card>

        <Card
          variant="glass"
          className="bg-slate-900 text-white p-8 relative overflow-hidden flex flex-col"
        >
          <div className="relative z-10 space-y-6 flex flex-col h-full">
            <div className="flex items-center justify-between">
              <h4 className="font-black text-xs uppercase tracking-[0.2em] text-indigo-400 italic">
                Campaign Output
              </h4>
              {generatedPoster && (
                <span className="bg-emerald-500 text-[8px] font-black uppercase px-2 py-1 rounded">
                  Visual Asset Ready
                </span>
              )}
            </div>

            <div className="flex-1 bg-white/5 backdrop-blur-md border border-white/10 p-6 rounded-[2rem] flex flex-col items-center justify-center text-center relative overflow-hidden min-h-[220px]">
              {isPosterGenerating ? (
                <div className="space-y-4">
                  <div className="w-10 h-10 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin mx-auto"></div>
                  <p className="text-indigo-400 font-black uppercase text-[10px] tracking-widest animate-pulse">
                    Rendering...
                  </p>
                </div>
              ) : marketingError ? (
                <ErrorBanner
                  variant="dark"
                  title={
                    lastMarketingAction === "poster"
                      ? "Poster generation failed"
                      : "Marketing copy failed"
                  }
                  message={marketingError}
                  onRetry={
                    lastMarketingAction === "poster"
                      ? handleGeneratePoster
                      : handleGenerateMarketing
                  }
                  retryLabel="Try Again"
                  className="w-full"
                />
              ) : generatedPoster ? (
                <img
                  loading="lazy"
                  src={generatedPoster}
                  className="w-full h-full object-cover rounded-2xl shadow-lg"
                  alt="Generated Campaign"
                />
              ) : generatedContent ? (
                <p className="text-lg font-bold italic leading-relaxed text-indigo-50">
                  "{generatedContent}"
                </p>
              ) : (
                <div className="opacity-40 space-y-2">
                  <span className="text-4xl">✨</span>
                  <p className="text-[10px] font-black uppercase tracking-widest">
                    Awaiting Creation
                  </p>
                </div>
              )}
            </div>

            {marketingSavedMessage && (
              <p
                role="status"
                className="text-xs font-bold text-emerald-300 bg-emerald-500/15 border border-emerald-400/30 rounded-xl px-3 py-2 text-center"
              >
                {marketingSavedMessage}
              </p>
            )}

            {(generatedContent || generatedPoster) && (
              <div className="grid grid-cols-2 gap-4">
                <Button
                  type="button"
                  variant="outline"
                  className="bg-white text-slate-900 border-none"
                  onClick={() =>
                    setMarketingSavedMessage("Asset saved to Shop Media Library")
                  }
                >
                  Save Asset
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  className="bg-emerald-600 hover:bg-emerald-700"
                  onClick={() =>
                    setMarketingSavedMessage(
                      "Campaign ready to share on WhatsApp Status",
                    )
                  }
                >
                  Launch 🚀
                </Button>
              </div>
            )}
          </div>
          <div className="absolute top-0 right-0 w-64 h-64 bg-indigo-600/20 rounded-full blur-[80px] pointer-events-none"></div>
        </Card>
      </div>

      {/* Smart Standee QR Assets */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-7 space-y-6">
          <div className="space-y-2">
            <h3 className="text-3xl font-black text-slate-900 italic tracking-tighter leading-none">
              Smart Standee &amp; UPI QR
            </h3>
            <p className="text-slate-500 text-sm font-bold uppercase opacity-80 italic tracking-tight">
              Scannable UPI QR code ready for counter print or acrylic standee order.
            </p>
          </div>

          <Card className="p-7 space-y-6">
            <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
              Customize Standee
            </h4>
            <div className="grid sm:grid-cols-2 gap-5">
              <Input
                label="Shop Display Name"
                value={qrShopName}
                onChange={(e) => {
                  setHasEditedQrShop(true);
                  setQrShopName(e.target.value);
                }}
              />
              <Input
                label="UPI Identifier"
                value={qrUpi}
                onChange={(e) => setQrUpi(e.target.value)}
              />
            </div>

            {qrFeedback && (
              <div
                role={qrFeedback.type === "error" ? "alert" : "status"}
                className={cn(
                  "px-4 py-3 rounded-2xl text-xs font-bold flex items-center gap-2 border",
                  qrFeedback.type === "success"
                    ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                    : "bg-rose-50 border-rose-200 text-rose-700",
                )}
              >
                {qrFeedback.type === "success" ? (
                  <CheckCircle2 size={16} className="shrink-0" />
                ) : (
                  <AlertCircle size={16} className="shrink-0" />
                )}
                <span>{qrFeedback.text}</span>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-4 pt-2">
              <Button
                type="button"
                variant="secondary"
                className="flex-1"
                leftIcon={<Download size={16} />}
                onClick={handleDownloadStandeePdf}
              >
                Download PDF
              </Button>
              <Button
                type="button"
                variant="primary"
                className="flex-1"
                leftIcon={<Package size={16} />}
                onClick={() => {
                  setQrFeedback(null);
                  setShowAcrylicForm((prev) => !prev);
                }}
              >
                {showAcrylicForm ? "Close Order Form" : "Order Acrylic"}
              </Button>
            </div>

            {showAcrylicForm && (
              <form
                onSubmit={handleOrderAcrylicSubmit}
                className="pt-4 border-t border-slate-100 space-y-4"
                noValidate
              >
                <p className="text-xs font-bold text-slate-600">
                  Enter your WhatsApp number so our team can confirm shipping
                  for your printed acrylic standee.
                </p>
                <div className="flex flex-col sm:flex-row gap-3">
                  <div className="flex-1">
                    <Input
                      label="WhatsApp Delivery Number"
                      type="tel"
                      placeholder="9876543210"
                      value={acrylicPhone}
                      onChange={(e) => setAcrylicPhone(e.target.value)}
                      disabled={isOrderingAcrylic}
                    />
                  </div>
                  <div className="flex items-end">
                    <Button
                      type="submit"
                      variant="primary"
                      isLoading={isOrderingAcrylic}
                      disabled={isOrderingAcrylic}
                      className="w-full sm:w-auto"
                    >
                      Submit Order Request
                    </Button>
                  </div>
                </div>
              </form>
            )}
          </Card>
        </div>

        <div className="lg:col-span-5 flex justify-center">
          <div className="bg-white p-2 shadow-2xl rounded-[3rem] border-[8px] border-gray-900 max-w-sm w-full">
            <div className="bg-indigo-600 rounded-[2.5rem] p-8 text-center text-white space-y-6 flex flex-col items-center">
              <div className="space-y-1">
                <h4 className="text-3xl font-black italic tracking-tighter">
                  DukaanMitra
                </h4>
                <p className="text-[8px] font-black uppercase tracking-[0.4em] opacity-80">
                  Scan &amp; Pay with UPI
                </p>
              </div>

              <div
                data-testid="upi-qr-preview"
                data-upi-uri={upiUri}
                className="bg-white p-4 rounded-3xl shadow-inner flex items-center justify-center w-52 h-52"
              >
                {qrSvg ? (
                  <div
                    aria-label={`UPI Payment QR Code for ${qrShopName}`}
                    className="w-full h-full [&>svg]:w-full [&>svg]:h-full"
                    dangerouslySetInnerHTML={{ __html: qrSvg }}
                  />
                ) : (
                  <p className="text-xs font-bold text-slate-500 px-3">
                    {qrError || "Generating QR..."}
                  </p>
                )}
              </div>

              <div className="space-y-2 w-full">
                <p className="font-black text-xl tracking-tight truncate px-4">
                  {qrShopName || "Your Shop Name"}
                </p>
                <div className="bg-indigo-800/50 py-2 px-4 rounded-full inline-block max-w-full">
                  <p className="text-[10px] font-bold tracking-widest opacity-90 truncate">
                    {qrUpi || "yourshop@upi"}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
