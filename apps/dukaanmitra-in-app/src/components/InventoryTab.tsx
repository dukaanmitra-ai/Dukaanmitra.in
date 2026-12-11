import { useState, FormEvent, useRef, useEffect } from "react";
import { Package, Search, Plus, Trash2, ArrowUpRight, Scale, ShieldAlert, ArrowDown, ArrowUp, X, ScanBarcode, Camera, Flashlight, FlashlightOff, Sparkles } from "lucide-react";
import { addProduct, updateProduct, deleteProduct, adjustStock, formatRupees } from "../utils";
import { Product } from "../types";
import { motion, AnimatePresence } from "motion/react";
import { BrowserMultiFormatReader } from "@zxing/library";

interface InventoryTabProps {
  products: Product[];
  onRefreshDB: () => void;
}

export default function InventoryTab({ products, onRefreshDB }: InventoryTabProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  
  // Modals state
  const [showAddModal, setShowAddModal] = useState(false);
  const [showAdjustModal, setShowAdjustModal] = useState(false);
  const [showAICatalogModal, setShowAICatalogModal] = useState(false);
  const [aiCatalogData, setAiCatalogData] = useState<any>(null);
  const [generatingCatalog, setGeneratingCatalog] = useState(false);
  
  // New Product fields
  const [newName, setNewName] = useState("");
  const [newStock, setNewStock] = useState<number>(0);
  const [newUnit, setNewUnit] = useState("kg");
  const [newPrice, setNewPrice] = useState<number>(0);
  const [newCostPrice, setNewCostPrice] = useState<number>(0);
  const [newThreshold, setNewThreshold] = useState<number>(10);
  const [newBarcode, setNewBarcode] = useState("");

  // Barcode Scanner State
  const [isScanning, setIsScanning] = useState(false);
  const [scanLoading, setScanLoading] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  
  const [hasTorch, setHasTorch] = useState(false);
  const [flashEnabled, setFlashEnabled] = useState(false);
  const [autoFlash, setAutoFlash] = useState(true);

  // Stop camera when unmounting or modal closes
  const stopCamera = () => {
    if (stream) {
      if (flashEnabled) {
        try {
           const track = stream.getVideoTracks()[0];
           track.applyConstraints({ advanced: [{ torch: false }] } as any).catch(() => {});
        } catch (e) {}
      }
      stream.getTracks().forEach((track) => track.stop());
      setStream(null);
    }
    setIsScanning(false);
    setFlashEnabled(false);
  };

  useEffect(() => {
    if (!showAddModal) {
      stopCamera();
    }
    return () => stopCamera();
  }, [showAddModal]);

  useEffect(() => {
    navigator.mediaDevices.enumerateDevices().then(deviceInfos => {
      const videoDevices = deviceInfos.filter(d => d.kind === 'videoinput');
      setDevices(videoDevices);
    }).catch(err => console.error("Error enumerating devices:", err));
  }, []);

  const startCamera = async (deviceIdToUse?: string) => {
    setScanLoading(false);
    setHasTorch(false);
    setFlashEnabled(false);
    setAutoFlash(true);

    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
    }

    try {
      const idToUse = deviceIdToUse || selectedDeviceId;
      const constraints: MediaStreamConstraints = {
        video: idToUse ? {
          deviceId: { exact: idToUse },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        } : {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        }
      };
      const mediaStream = await navigator.mediaDevices.getUserMedia(constraints);
      setStream(mediaStream);
      setIsScanning(true);

      if (!idToUse && mediaStream.getVideoTracks().length > 0) {
        setSelectedDeviceId(mediaStream.getVideoTracks()[0].getSettings().deviceId || "");
      }
      
      setTimeout(async () => {
        if (videoRef.current) {
          videoRef.current.srcObject = mediaStream;
          
          try {
            const track = mediaStream.getVideoTracks()[0];
            const capabilities = typeof track.getCapabilities === "function" ? track.getCapabilities() : {} as any;
            
            if (capabilities.torch) {
              setHasTorch(true);
            }

            if (capabilities.zoom) {
              track.applyConstraints({
                advanced: [{ zoom: Math.min(2.5, capabilities.zoom.max || 2) }]
              } as any).catch(() => {});
            }
          } catch (e) {}

          const codeReader = new BrowserMultiFormatReader();
          codeReader.decodeFromVideoElementContinuously(videoRef.current, async (result, err) => {
            if (result) {
              codeReader.reset();
              const barcode = result.getText();
              setNewBarcode(barcode);
              stopCamera();
              
              // Play beep
              try {
                const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
                const oscillator = audioCtx.createOscillator();
                const gainNode = audioCtx.createGain();
                oscillator.type = "sine";
                oscillator.frequency.setValueAtTime(800, audioCtx.currentTime);
                gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
                oscillator.connect(gainNode);
                gainNode.connect(audioCtx.destination);
                oscillator.start();
                setTimeout(() => oscillator.stop(), 150);
              } catch (e) {}

              // Optionally look up OpenFoodFacts to prefill name
              setScanLoading(true);
              try {
                const response = await fetch(`https://world.openfoodfacts.org/api/v2/product/${barcode}.json`);
                const data = await response.json();
                if (data && data.product) {
                  const productName = data.product.product_name || data.product.generic_name || data.product.brands;
                  if (productName && !newName) {
                    setNewName(productName);
                  }
                }
              } catch (e) {}
              setScanLoading(false);
            }
          });
        }
      }, 100);
    } catch (err: any) {
      console.error(err);
      alert("कैमरा चालू नहीं हो सका। कृपया अनुमति दें।");
    }
  };

  const toggleFlash = async () => {
    if (!stream) return;
    try {
      const track = stream.getVideoTracks()[0];
      const newFlashState = !flashEnabled;
      await track.applyConstraints({
        advanced: [{ torch: newFlashState }]
      } as any);
      setFlashEnabled(newFlashState);
      setAutoFlash(false); 
    } catch (e) {
      console.warn("Could not toggle flash", e);
    }
  };

  useEffect(() => {
    let animationFrameId: number;
    let lastCheck = Date.now();
    
    const checkDarkness = () => {
      if (!isScanning || !videoRef.current || !hasTorch || !autoFlash || !stream) return;
      
      const now = Date.now();
      if (now - lastCheck > 1000) {
        lastCheck = now;
        try {
          const video = videoRef.current;
          if (video.videoWidth === 0) return;
          
          const canvas = document.createElement("canvas");
          canvas.width = 64;
          canvas.height = 64;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const data = imageData.data;
            
            let totalBrightness = 0;
            for (let i = 0; i < data.length; i += 4) {
              const r = data[i];
              const g = data[i+1];
              const b = data[i+2];
              totalBrightness += (r * 299 + g * 587 + b * 114) / 1000;
            }
            const avgBrightness = totalBrightness / (canvas.width * canvas.height);
            
            const isDark = avgBrightness < 50; 
            
            if (isDark && !flashEnabled) {
               const track = stream.getVideoTracks()[0];
               track.applyConstraints({ advanced: [{ torch: true }] } as any).then(() => setFlashEnabled(true)).catch(() => {});
            } else if (!isDark && flashEnabled) {
               const track = stream.getVideoTracks()[0];
               track.applyConstraints({ advanced: [{ torch: false }] } as any).then(() => setFlashEnabled(false)).catch(() => {});
            }
          }
        } catch (e) {}
      }
      animationFrameId = requestAnimationFrame(checkDarkness);
    };
    
    if (isScanning && hasTorch && autoFlash && stream) {
      animationFrameId = requestAnimationFrame(checkDarkness);
    }
    
    return () => {
      if (animationFrameId) cancelAnimationFrame(animationFrameId);
    };
  }, [isScanning, stream, hasTorch, autoFlash, flashEnabled]);

  // Stock Adjustment fields
  const [adjustType, setAdjustType] = useState<'in' | 'out'>('in');
  const [adjustQty, setAdjustQty] = useState<number>(0);
  const [adjustNotes, setAdjustNotes] = useState("");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [filterTab, setFilterTab] = useState("all");

  const filteredProducts = products.filter(p => {
    const matchesSearch = p.name.toLowerCase().includes(searchQuery.toLowerCase());
    if (!matchesSearch) return false;
    if (filterTab === "low") return p.stock > 0 && p.stock <= p.lowStockThreshold;
    if (filterTab === "out") return p.stock === 0;
    return true;
  });

  const selectedProduct = products.find(p => p.id === selectedProductId);

  const [aiLoading, setAiLoading] = useState(false);

  const handleAILookup = async () => {
    if (!newName.trim()) {
      setError("AI सुझाव के लिए पहले उत्पाद का नाम दर्ज करें।");
      return;
    }
    setAiLoading(true);
    setError("");
    try {
      const authData = localStorage.getItem("dukaanmitra_auth");
      const token = authData ? JSON.parse(authData).token : "";
      
      const res = await fetch("/api/ai/product-lookup", {
        method: "POST",
        headers: { 
          "Content-Type": "application/json",
          ...(token ? { "Authorization": `Bearer ${token}` } : {})
        },
        body: JSON.stringify({ productName: newName })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.name) setNewName(data.name);
        if (data.price) setNewPrice(data.price);
        if (data.costPrice) setNewCostPrice(data.costPrice);
        if (data.unit) setNewUnit(data.unit);
        if (data.barcode) setNewBarcode(data.barcode);
      } else {
         const errorText = await res.text();
         console.error("AI Lookup failed:", errorText);
         setError("AI सुझाव विफल।");
      }
    } catch (err) {
      console.error(err);
      setError("AI सुझाव में त्रुटि।");
    } finally {
      setAiLoading(false);
    }
  };

  const handleGenerateCatalog = async () => {
    setGeneratingCatalog(true);
    setError("");
    try {
      const authData = localStorage.getItem("dukaanmitra_auth");
      const token = authData ? JSON.parse(authData).token : "";
      
      const response = await fetch("/api/ai/suggest-catalog", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        }
      });
      
      if (!response.ok) {
        throw new Error("Failed to generate catalog");
      }
      
      const data = await response.json();
      setAiCatalogData(data);
    } catch (err: any) {
      console.error(err);
      setError("AI Catalog generation failed.");
    } finally {
      setGeneratingCatalog(false);
    }
  };

  const handleApplyAICatalogItem = (item: any) => {
    setNewName(item.name);
    setNewUnit(item.unit || "pcs");
    setNewPrice(item.suggestedPrice || 0);
    setNewCostPrice(item.suggestedCostPrice || 0);
    setNewStock(10);
    setNewThreshold(5);
    setShowAICatalogModal(false);
    setShowAddModal(true);
  };

  // Handle Add Product
  const handleAddSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setLoading(true);
    setError("");
    try {
      // Implement Custom Barcode Strategy (MitraOS Layer 2 & 6)
      let finalBarcode = newBarcode.trim();
      if (!finalBarcode) {
        // Generate internal custom barcode for non-GS1 products
        const randomId = Math.floor(Math.random() * 10000000);
        finalBarcode = `DM-${String(randomId).padStart(7, '0')}`;
      }

      await addProduct(
        newName,
        newStock,
        newUnit,
        newPrice,
        newCostPrice,
        newThreshold,
        finalBarcode
      );
      onRefreshDB();
      setShowAddModal(false);
      setNewName("");
      setNewStock(0);
      setNewPrice(0);
      setNewCostPrice(0);
      setNewBarcode("");
    } catch (err: any) {
      setError(err.message || "Failed to add product");
    } finally {
      setLoading(false);
    }
  };

  // Handle Delete Product
  const handleDeleteProduct = async (id: string) => {
    if (!confirm("क्या आप वाकई इस आइटम को इन्वेंटरी से हटाना चाहते हैं?")) return;
    try {
      await deleteProduct(id);
      setSelectedProductId(null);
      onRefreshDB();
    } catch (err: any) {
      alert("उत्पाद हटाने में असमर्थ: " + err.message);
    }
  };

  // Handle Stock Adjust Submit
  const handleAdjustSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedProductId || adjustQty <= 0) return;
    setLoading(true);
    setError("");
    try {
      await adjustStock(
        selectedProductId,
        adjustQty,
        adjustType,
        adjustNotes || `स्टॉक मैनुअल ${adjustType === 'in' ? 'खरीद' : 'निकासी'}`
      );
      onRefreshDB();
      setShowAdjustModal(false);
      setAdjustQty(0);
      setAdjustNotes("");
    } catch (err: any) {
      setError(err.message || "Failed to adjust stock");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 font-hindi select-none">
      
      {/* Left 1/3 - Products List */}
      <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm flex flex-col h-[650px]">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold font-brand-title text-slate-800 flex items-center gap-1.5">
            <Package className="w-5 h-5 text-emerald-600" /> स्टॉक सूची (Stock Items)
          </h3>
          <div className="flex gap-2">
            
            <button
              onClick={() => setShowAddModal(true)}
              className="p-2 bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 shadow-md transition-all cursor-pointer flex items-center gap-1 text-sm font-semibold"
            >
              <Plus className="w-4 h-4" /> नया स्टॉक आइटम
            </button>
          </div>
        </div>

        {/* Search */}
        <div className="relative mb-4">
          <span className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
            <Search className="w-4 h-4" />
          </span>
          <input
            type="text"
            placeholder="Search products..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="block w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-emerald-600 focus:bg-white text-sm"
          />
        </div>
        <div className="flex items-center gap-2 mt-3 overflow-x-auto pb-1 no-scrollbar">
          {['All', 'Low Stock', 'Out of Stock'].map((tab) => {
            const id = tab === 'All' ? 'all' : tab === 'Low Stock' ? 'low' : 'out';
            return (
              <button
                key={id}
                onClick={() => setFilterTab(id)}
                className={`px-3 py-1.5 text-xs font-bold rounded-full whitespace-nowrap transition-colors ${filterTab === id ? 'bg-emerald-600 text-white shadow-sm' : 'bg-slate-100 text-slate-600 hover:bg-slate-200 cursor-pointer'}`}
              >
                {tab}
              </button>
            );
          })}
        </div>

        {/* Products List Rows */}
        <div className="flex-1 overflow-y-auto space-y-2 pr-1">
          {filteredProducts.length === 0 ? (
            <div className="text-center py-10 text-slate-400 text-sm">
              कोई उत्पाद नहीं मिला।
            </div>
          ) : (
            filteredProducts.map((prod) => {
              const isSelected = prod.id === selectedProductId;
              const isLowStock = prod.stock <= prod.lowStockThreshold;
              return (
                <div
                  key={prod.id}
                  onClick={() => setSelectedProductId(prod.id)}
                  className={`p-3.5 rounded-xl border transition-all cursor-pointer flex items-center justify-between ${
                    isSelected
                      ? "bg-emerald-50/70 border-emerald-500/30 ring-1 ring-emerald-500/15"
                      : isLowStock
                      ? "bg-rose-50/50 border-rose-100 hover:bg-rose-50"
                      : "bg-white border-slate-100 hover:bg-slate-50"
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-1.5">
                      <p className="font-bold text-slate-800 text-base">{prod.name}</p>
                      {isLowStock && (
                        <span className="bg-rose-600 text-white text-[9px] font-bold px-1.5 py-0.5 rounded-full flex items-center gap-0.5 uppercase">
                          <ShieldAlert className="w-2.5 h-2.5" /> कम स्टॉक
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 font-mono">
                      दर: {formatRupees(prod.price)} / {prod.unit}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className={`font-mono font-bold text-base ${isLowStock ? "text-rose-600" : "text-emerald-700"}`}>
                      {prod.stock} {prod.unit}
                    </p>
                    <p className="text-[10px] text-slate-400">उपलब्ध स्टॉक</p>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Right 2/3 - Selected Product Detail & Adjustments */}
      <div className="lg:col-span-2 bg-white rounded-2xl p-6 border border-slate-200 shadow-sm h-[650px] flex flex-col">
        {selectedProduct ? (
          <div className="flex flex-col h-full space-y-6">
            
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-slate-100 pb-4 gap-3">
              <div>
                <h3 className="text-xl font-bold font-brand-title text-slate-800 flex items-center gap-2">
                  {selectedProduct.name} स्टॉक विवरण
                </h3>
                <p className="text-xs text-slate-400 font-mono">
                  ID: {selectedProduct.id} • अंतिम अपडेट: {new Date(selectedProduct.updatedAt).toLocaleDateString("hi-IN")}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => setShowAdjustModal(true)}
                  className="px-4 py-2.5 bg-sky-600 hover:bg-sky-700 text-white rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-md"
                >
                  <Scale className="w-4 h-4" /> स्टॉक अपडेट करें
                </button>
                <button
                  onClick={() => handleDeleteProduct(selectedProduct.id)}
                  className="p-2 text-slate-400 hover:text-rose-500 hover:bg-rose-50 rounded-lg transition-all cursor-pointer"
                  title="उत्पाद हटाएँ"
                >
                  <Trash2 className="w-4.5 h-4.5" />
                </button>
              </div>
            </div>

            {/* Info Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200/50 space-y-1">
                <span className="text-[10px] uppercase font-bold text-slate-400">बिक्री मूल्य (Selling Price)</span>
                <p className="text-xl font-extrabold text-slate-800 font-mono">{formatRupees(selectedProduct.price)} <span className="text-xs font-normal">/{selectedProduct.unit}</span></p>
              </div>

              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200/50 space-y-1">
                <span className="text-[10px] uppercase font-bold text-slate-400">खरीद मूल्य (Cost Price)</span>
                <p className="text-xl font-extrabold text-slate-800 font-mono">{formatRupees(selectedProduct.costPrice)} <span className="text-xs font-normal">/{selectedProduct.unit}</span></p>
              </div>

              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200/50 space-y-1">
                <span className="text-[10px] uppercase font-bold text-slate-400">अनुमानित लाभ मार्जिन</span>
                <p className="text-xl font-extrabold text-emerald-700 font-mono">
                  +{formatRupees(selectedProduct.price - selectedProduct.costPrice)}
                  <span className="text-xs font-semibold ml-1">({((selectedProduct.price - selectedProduct.costPrice) / selectedProduct.price * 100).toFixed(0)}%)</span>
                </p>
              </div>
            </div>

            {/* Current Stock Banner */}
            <div className={`p-5 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between border ${
              selectedProduct.stock <= selectedProduct.lowStockThreshold 
                ? 'bg-rose-50 border-rose-150 text-rose-900' 
                : 'bg-emerald-50 border-emerald-150 text-emerald-900'
            }`}>
              <div className="space-y-1">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">उपलब्ध कुल स्टॉक (Current Stock)</h4>
                <p className="text-3xl font-extrabold font-mono mt-0.5 flex items-baseline gap-1">
                  {selectedProduct.stock} <span className="text-lg font-semibold">{selectedProduct.unit}</span>
                </p>
              </div>
              
              <div className="text-xs mt-3 sm:mt-0 font-semibold space-y-1.5 text-slate-600">
                <p>⚠️ कम स्टॉक सीमा (Alert Level): <span className="font-mono font-bold text-slate-800">{selectedProduct.lowStockThreshold} {selectedProduct.unit}</span></p>
                {selectedProduct.stock <= selectedProduct.lowStockThreshold ? (
                  <p className="text-rose-600 font-bold flex items-center gap-1">
                    <ShieldAlert className="w-4 h-4 inline animate-bounce" /> तुरंत स्टॉक ऑर्डर करने की आवश्यकता है!
                  </p>
                ) : (
                  <p className="text-emerald-700 font-bold">✓ स्टॉक का स्तर सुरक्षित है।</p>
                )}
              </div>
            </div>

            {/* Inventory Usage Help */}
            <div className="bg-slate-50/50 border border-slate-200 rounded-xl p-4 text-xs space-y-1.5 text-slate-600 leading-relaxed">
              <p className="font-bold text-slate-700 flex items-center gap-1">💡 मुनीम सुझाव (Digital Munim Advice)</p>
              <p>1. "स्टॉक अपडेट करें" बटन का उपयोग थोक में सामान खरीदने (स्टॉक बढ़ाने) या बिक्री के रिकॉर्ड के लिए स्टॉक घटाने के लिए करें।</p>
              <p>2. Munim AI चैट स्क्रीन में बोलकर भी स्टॉक मैनेज किया जा सकता है, जैसे "दूध पैकेट 20 स्टॉक जोड़ो"। AI इसे खुद समझकर अपडेट कर देगा।</p>
            </div>

          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center text-slate-400 space-y-3">
            <Package className="w-16 h-16 text-slate-300" />
            <h4 className="text-lg font-bold">उत्पाद चुनें</h4>
            <p className="text-sm max-w-sm">बाईं ओर दी गई सूची से किसी उत्पाद पर क्लिक करें ताकि उसका विस्तृत स्टॉक स्तर और लाभ मार्जिन देख सकें।</p>
          </div>
        )}
      </div>

      
      {/* Modal: AI Catalog Suggestion */}
      <AnimatePresence>
        {showAICatalogModal && (
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-3xl p-6 max-w-lg w-full border border-slate-200 shadow-2xl relative max-h-[90vh] overflow-y-auto"
            >
              <button
                onClick={() => setShowAICatalogModal(false)}
                className="absolute top-4 right-4 p-1.5 text-slate-400 hover:text-slate-600 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>

              <h3 className="text-lg font-bold font-brand-title text-indigo-700 mb-2 flex items-center gap-1.5">
                <Sparkles className="w-5 h-5" /> AI Inventory Catalog
              </h3>
              
              {!aiCatalogData && !generatingCatalog && (
                <div className="text-center py-8">
                  <div className="w-16 h-16 bg-indigo-100 rounded-full flex items-center justify-center mx-auto mb-4">
                    <Sparkles className="w-8 h-8 text-indigo-600" />
                  </div>
                  <p className="text-slate-600 mb-6">
                    Our AI will analyze your shop's category and suggest a list of 10-15 common items you should keep in stock, along with personalized inventory strategies.
                  </p>
                  <button
                    onClick={handleGenerateCatalog}
                    className="px-6 py-3 bg-indigo-600 text-white rounded-xl font-bold shadow-md hover:bg-indigo-700 transition-colors"
                  >
                    Generate Catalog Suggestions
                  </button>
                </div>
              )}
              
              {generatingCatalog && (
                <div className="text-center py-12">
                  <div className="w-12 h-12 border-4 border-indigo-200 border-t-indigo-600 rounded-full animate-spin mx-auto mb-4"></div>
                  <p className="text-indigo-600 font-bold animate-pulse">Analyzing your business & generating catalog...</p>
                </div>
              )}
              
              {aiCatalogData && !generatingCatalog && (
                <div className="mt-4">
                  <div className="bg-indigo-50 border border-indigo-100 p-4 rounded-xl mb-6">
                    <h4 className="font-bold text-indigo-900 mb-1 flex items-center gap-1 text-sm"><Sparkles className="w-4 h-4"/> AI Strategy</h4>
                    <p className="text-indigo-800 text-sm">{aiCatalogData.strategy}</p>
                  </div>
                  
                  <h4 className="font-bold text-slate-800 mb-3 text-sm flex items-center justify-between">
                    Suggested Items
                    <span className="text-xs font-normal text-slate-500 bg-slate-100 px-2 py-1 rounded-full">{aiCatalogData.catalog?.length || 0} items</span>
                  </h4>
                  
                  <div className="space-y-2 max-h-[40vh] overflow-y-auto pr-2">
                    {aiCatalogData.catalog?.map((item: any, idx: number) => (
                      <div key={idx} className="flex items-center justify-between p-3 border border-slate-100 rounded-xl hover:border-indigo-200 hover:bg-indigo-50 transition-colors">
                        <div>
                          <p className="font-bold text-slate-800 text-sm">{item.name}</p>
                          <p className="text-xs text-slate-500">Unit: {item.unit} | Suggested Price: ₹{item.suggestedPrice}</p>
                        </div>
                        <button
                          onClick={() => handleApplyAICatalogItem(item)}
                          className="px-3 py-1.5 bg-white border border-indigo-200 text-indigo-700 rounded-lg text-xs font-bold shadow-sm hover:bg-indigo-600 hover:text-white transition-colors"
                        >
                          Add to Inventory
                        </button>
                      </div>
                    ))}
                  </div>
                  
                  <div className="mt-6 text-center">
                    <button
                      onClick={handleGenerateCatalog}
                      className="text-indigo-600 text-sm font-bold hover:underline"
                    >
                      Regenerate Suggestions
                    </button>
                  </div>
                </div>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 1. Modal: Add Product */}
      <AnimatePresence>
        {showAddModal && (
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-3xl p-6 max-w-md w-full border border-slate-200 shadow-2xl relative"
            >
              <button
                onClick={() => setShowAddModal(false)}
                className="absolute top-4 right-4 p-1.5 text-slate-400 hover:text-slate-600 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>

              <h3 className="text-lg font-bold font-brand-title text-slate-800 mb-4 flex items-center gap-1.5">
                📦 नया उत्पाद इन्वेंटरी में जोड़ें
              </h3>

              {error && (
                <div className="bg-rose-50 border border-rose-200 text-rose-700 p-3 rounded-xl text-xs mb-4">
                  {error}
                </div>
              )}

              <form onSubmit={handleAddSubmit} className="space-y-4 max-h-[75vh] overflow-y-auto pr-1">
                
                {/* Barcode Scanner Section */}
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4">
                  <div className="flex items-center justify-between mb-3">
                    <label className="block text-slate-800 text-sm font-bold flex items-center gap-1.5">
                      <ScanBarcode className="w-4 h-4 text-emerald-600" /> बारकोड स्कैन (वैकल्पिक)
                    </label>
                    <button
                      type="button"
                      onClick={() => isScanning ? stopCamera() : startCamera()}
                      className={`text-xs font-bold px-3 py-1.5 rounded-lg flex items-center gap-1 transition-all ${
                        isScanning 
                          ? "bg-rose-100 text-rose-700 hover:bg-rose-200" 
                          : "bg-emerald-100 text-emerald-700 hover:bg-emerald-200"
                      }`}
                    >
                      {isScanning ? (
                        <><X className="w-3.5 h-3.5" /> बंद करें</>
                      ) : (
                        <><Camera className="w-3.5 h-3.5" /> कैमरा खोलें</>
                      )}
                    </button>
                  </div>

                  {isScanning && (
                    <div className="relative w-full h-48 bg-black rounded-xl overflow-hidden mb-3 shadow-inner">
                      <video
                        ref={videoRef}
                        className="w-full h-full object-cover"
                        autoPlay
                        playsInline
                        muted
                      />
                      <div className="absolute top-2 left-2 z-10">
                        {devices.length > 1 && (
                          <select 
                            value={selectedDeviceId}
                            onChange={(e) => {
                              setSelectedDeviceId(e.target.value);
                              startCamera(e.target.value);
                            }}
                            className="bg-black/60 text-white text-[10px] px-2 py-1.5 rounded-lg focus:outline-none max-w-[120px] truncate"
                          >
                            {devices.map((d, i) => (
                              <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>
                            ))}
                          </select>
                        )}
                      </div>
                      {hasTorch && (
                        <button
                          type="button"
                          onClick={toggleFlash}
                          className="absolute top-2 right-2 z-10 p-2 bg-black/60 hover:bg-black/80 text-white rounded-full transition-all"
                        >
                          {flashEnabled ? (
                            <Flashlight className="w-4 h-4 text-amber-400" />
                          ) : (
                            <FlashlightOff className="w-4 h-4 text-slate-300" />
                          )}
                        </button>
                      )}
                      <div className="absolute inset-0 border-2 border-emerald-500/50 m-6 rounded-lg pointer-events-none">
                        <div className="absolute top-0 left-0 w-4 h-4 border-t-2 border-l-2 border-emerald-500"></div>
                        <div className="absolute top-0 right-0 w-4 h-4 border-t-2 border-r-2 border-emerald-500"></div>
                        <div className="absolute bottom-0 left-0 w-4 h-4 border-b-2 border-l-2 border-emerald-500"></div>
                        <div className="absolute bottom-0 right-0 w-4 h-4 border-b-2 border-r-2 border-emerald-500"></div>
                      </div>
                      
                      {scanLoading && (
                        <div className="absolute inset-0 bg-black/60 flex items-center justify-center backdrop-blur-sm">
                          <div className="bg-white/90 px-4 py-2 rounded-xl text-emerald-800 text-xs font-bold shadow-lg flex items-center gap-2 animate-pulse">
                            <div className="w-3 h-3 border-2 border-emerald-600 border-t-transparent rounded-full animate-spin"></div>
                            डेटा खोजा जा रहा है...
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <input
                    type="text"
                    value={newBarcode}
                    onChange={(e) => setNewBarcode(e.target.value)}
                    className="w-full bg-white border border-slate-200 p-2.5 rounded-xl text-slate-800 text-sm focus:outline-none focus:border-emerald-600 font-mono tracking-wider"
                    placeholder="स्कैन करें या बारकोड दर्ज करें (890123...)"
                  />
                  <p className="text-[10px] text-slate-400 mt-1.5 leading-tight">
                    कैमरा से बारकोड स्कैन करने पर उत्पाद का नाम (यदि उपलब्ध हो) अपने आप भर जाएगा।
                  </p>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-slate-600 text-xs font-bold">उत्पाद का नाम (Product Name) *</label>
                    <button type="button" onClick={handleAILookup} disabled={aiLoading || !newName} className="text-xs text-indigo-600 font-bold flex items-center gap-1 hover:text-indigo-800 disabled:opacity-50">
                      {aiLoading ? <span className="animate-pulse">Fetching...</span> : <><Sparkles className="w-3 h-3" /> AI Auto-Fill</>}
                    </button>
                  </div>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 p-2.5 rounded-xl text-slate-800 text-sm focus:outline-none focus:border-emerald-600"
                    placeholder="जैसे: बासमती चावल, चाय पत्ती"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 text-xs font-bold mb-1">प्रारंभिक स्टॉक (Stock Quantity)</label>
                    <input
                      type="number"
                      required
                      min={0}
                      value={newStock || ""}
                      onChange={(e) => setNewStock(Number(e.target.value))}
                      className="w-full bg-slate-50 border border-slate-200 p-2.5 rounded-xl text-slate-800 text-sm focus:outline-none focus:border-emerald-600 font-mono"
                      placeholder="0"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 text-xs font-bold mb-1">इकाई (Unit)</label>
                    <select
                      value={newUnit}
                      onChange={(e) => setNewUnit(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 p-2.5 rounded-xl text-slate-800 text-sm focus:outline-none focus:border-emerald-600"
                    >
                      <option value="kg">किलोग्राम (kg)</option>
                      <option value="piece">पीस (piece)</option>
                      <option value="packet">पैकेट (packet)</option>
                      <option value="litre">लीटर (litre)</option>
                      <option value="gram">ग्राम (gram)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 text-xs font-bold mb-1">बिक्री दर (Selling Price) *</label>
                    <input
                      type="number"
                      required
                      min={1}
                      value={newPrice || ""}
                      onChange={(e) => setNewPrice(Number(e.target.value))}
                      className="w-full bg-slate-50 border border-slate-200 p-2.5 rounded-xl text-slate-800 text-sm focus:outline-none focus:border-emerald-600 font-mono"
                      placeholder="₹ 0"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 text-xs font-bold mb-1">लागत मूल्य (Cost Price) *</label>
                    <input
                      type="number"
                      required
                      min={1}
                      value={newCostPrice || ""}
                      onChange={(e) => setNewCostPrice(Number(e.target.value))}
                      className="w-full bg-slate-50 border border-slate-200 p-2.5 rounded-xl text-slate-800 text-sm focus:outline-none focus:border-emerald-600 font-mono"
                      placeholder="₹ 0"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-slate-600 text-xs font-bold mb-1">कम स्टॉक सीमा (Low Stock Warning Alert Level)</label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={newThreshold}
                    onChange={(e) => setNewThreshold(Number(e.target.value))}
                    className="w-full bg-slate-50 border border-slate-200 p-2.5 rounded-xl text-slate-800 text-sm focus:outline-none focus:border-emerald-600 font-mono"
                  />
                  <p className="text-[10px] text-slate-400 mt-1">स्टॉक इस संख्या से कम होने पर चेतावनी दिखेगी।</p>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3 bg-emerald-600 text-white font-bold rounded-xl hover:bg-emerald-700 transition-all text-sm cursor-pointer shadow-md"
                >
                  {loading ? "सहेजा जा रहा है..." : "इन्वेंटरी में दर्ज करें"}
                </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 2. Modal: Adjust Stock */}
      <AnimatePresence>
        {showAdjustModal && (
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-3xl p-6 max-w-md w-full border border-slate-200 shadow-2xl relative"
            >
              <button
                onClick={() => setShowAdjustModal(false)}
                className="absolute top-4 right-4 p-1.5 text-slate-400 hover:text-slate-600 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>

              <h3 className="text-lg font-bold font-brand-title text-slate-800 mb-4 flex items-center gap-1.5">
                ⚡ स्टॉक मात्रा बढ़ाएं या घटाएं
              </h3>

              {error && (
                <div className="bg-rose-50 border border-rose-200 text-rose-700 p-3 rounded-xl text-xs mb-4">
                  {error}
                </div>
              )}

              <form onSubmit={handleAdjustSubmit} className="space-y-4">
                <div>
                  <label className="block text-slate-600 text-xs font-bold mb-2">अपडेट का प्रकार</label>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setAdjustType('in')}
                      className={`py-2.5 rounded-xl text-sm font-bold border transition-all cursor-pointer text-center flex items-center justify-center gap-1.5 ${
                        adjustType === 'in'
                          ? "bg-emerald-50 border-emerald-300 text-emerald-800 ring-2 ring-emerald-500/10"
                          : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      <ArrowUp className="w-4 h-4" /> स्टॉक जोड़ें (+)
                    </button>
                    <button
                      type="button"
                      onClick={() => setAdjustType('out')}
                      className={`py-2.5 rounded-xl text-sm font-bold border transition-all cursor-pointer text-center flex items-center justify-center gap-1.5 ${
                        adjustType === 'out'
                          ? "bg-rose-50 border-rose-350 text-rose-800 ring-2 ring-rose-500/10"
                          : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      <ArrowDown className="w-4 h-4" /> स्टॉक निकालें (-)
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-slate-600 text-xs font-bold mb-1">मात्रा (Quantity in {selectedProduct?.unit}) *</label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={adjustQty || ""}
                    onChange={(e) => setAdjustQty(Number(e.target.value))}
                    className="w-full bg-slate-50 border border-slate-200 p-2.5 rounded-xl text-slate-800 text-base font-bold focus:outline-none focus:border-emerald-600 font-mono"
                    placeholder={`जैसे: 10 ${selectedProduct?.unit}`}
                  />
                </div>

                <div>
                  <label className="block text-slate-600 text-xs font-bold mb-1">टिप्पणी / विवरण (Notes)</label>
                  <input
                    type="text"
                    value={adjustNotes}
                    onChange={(e) => setAdjustNotes(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 p-2.5 rounded-xl text-slate-800 text-sm focus:outline-none focus:border-emerald-600"
                    placeholder="जैसे: थोक बाजार से खरीद, या सामान्य निकासी"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3 bg-emerald-600 text-white font-bold rounded-xl hover:bg-emerald-700 transition-all text-sm cursor-pointer shadow-md"
                >
                  {loading ? "स्टॉक अपडेट किया जा रहा है..." : "स्टॉक अपडेट सहेजें"}
                </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

    </div>
  );
}
