import React, { useMemo, useState } from "react";
import {
  generateMarketingContent,
  generateMarketingPoster,
} from "../../services/geminiService";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { ErrorBanner } from "../ui/ErrorBanner";
import { Input } from "../ui/Input";
import { useStoreDashboard } from "./StoreDashboardContext";

const QR_PATTERN = [
  true, true, true, false, true,
  true, false, true, true, false,
  true, true, false, true, true,
  false, true, true, false, true,
  true, false, true, true, true,
];

export const MarketingQrModule: React.FC = () => {
  const { isDemoMode, store } = useStoreDashboard();

  const [marketingType, setMarketingType] = useState("Festival Greeting");
  const [marketingDetails, setMarketingDetails] = useState("");
  const [generatedContent, setGeneratedContent] = useState("");
  const [generatedPoster, setGeneratedPoster] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isPosterGenerating, setIsPosterGenerating] = useState(false);
  const [marketingError, setMarketingError] = useState<string | null>(null);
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
  const [qrUpi, setQrUpi] = useState("sharmakirana@upi");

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
                <div
                  data-testid={
                    lastMarketingAction === "poster"
                      ? "poster-error-banner"
                      : "marketing-error-banner"
                  }
                  className="w-full"
                >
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
                    isRetrying={isGenerating || isPosterGenerating}
                    className="w-full"
                  />
                </div>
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

            {(generatedContent || generatedPoster) && (
              <div className="grid grid-cols-2 gap-4">
                <Button
                  type="button"
                  variant="outline"
                  className="bg-white text-slate-900 border-none"
                  onClick={() => alert("Asset saved to Shop Media Library")}
                >
                  Save Asset
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  className="bg-emerald-600 hover:bg-emerald-700"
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
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        <div className="lg:col-span-7 space-y-6">
          <div className="space-y-2">
            <h3 className="text-3xl font-black text-slate-900 italic tracking-tighter leading-none">
              Smart Standee &amp; UPI QR
            </h3>
            <p className="text-slate-500 text-sm font-bold uppercase opacity-80 italic tracking-tight">
              Your physical bridge to digital finance.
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
                onChange={(e) => setQrShopName(e.target.value)}
              />
              <Input
                label="UPI Identifier"
                value={qrUpi}
                onChange={(e) => setQrUpi(e.target.value)}
              />
            </div>
            <div className="flex gap-4 pt-2">
              <Button type="button" variant="secondary" className="flex-1">
                Download PDF
              </Button>
              <Button type="button" variant="primary" className="flex-1">
                Order Acrylic
              </Button>
            </div>
          </Card>
        </div>

        <div className="lg:col-span-5 flex justify-center">
          <div className="bg-white p-2 shadow-2xl rounded-[3rem] border-[8px] border-gray-900 max-w-sm w-full transform -rotate-2 hover:rotate-0 transition-transform duration-500">
            <div className="bg-indigo-600 rounded-[2.5rem] p-8 text-center text-white space-y-6 flex flex-col items-center">
              <div className="space-y-1">
                <h4 className="text-3xl font-black italic tracking-tighter">
                  DukaanMitra
                </h4>
                <p className="text-[8px] font-black uppercase tracking-[0.4em] opacity-80">
                  Aapka Digital Munim
                </p>
              </div>

              <div className="bg-white p-6 rounded-3xl shadow-inner flex items-center justify-center relative w-44 h-44">
                <div className="grid grid-cols-5 gap-1 w-full h-full">
                  {QR_PATTERN.map((filled, i) => (
                    <div
                      key={i}
                      className={`rounded-sm ${filled ? "bg-gray-900" : "bg-transparent"}`}
                    />
                  ))}
                </div>
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="bg-white p-2 rounded-xl shadow-lg">
                    <div className="w-8 h-8 bg-indigo-600 rounded-lg flex items-center justify-center text-white font-black text-xs">
                      ₹
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-2 w-full">
                <p className="font-black text-lg tracking-tight truncate px-4">
                  {qrShopName}
                </p>
                <div className="bg-indigo-800/50 py-2 px-4 rounded-full inline-block">
                  <p className="text-[10px] font-bold tracking-widest opacity-90">
                    {qrUpi}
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
