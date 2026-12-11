import { useState, useRef, useEffect, FormEvent, ChangeEvent } from "react";
import { Sparkles, ArrowRight, Check, AlertCircle, Copy, Share2, Volume2, Mic, Camera, Upload, RefreshCw, Trash2, ShoppingCart, ArrowDownToLine, Video, VideoOff, ScanLine, Zap, Flashlight, FlashlightOff } from "lucide-react";
import { parseAIMunim, addCustomer, addProduct, addTransaction, adjustStock, formatRupees, voiceQueriesFallback, scanBillPhoto, logMarketResearch, verifyBarcodeVisual } from "../utils";
import { Customer, Product, ParsedAISuggestion } from "../types";
import { motion, AnimatePresence } from "motion/react";
import { BrowserMultiFormatReader } from "@zxing/library";

interface AIInputProps {
  user?: any;
  customers: Customer[];
  products: Product[];
  onRefreshDB: () => void;
}

type ModeTab = "write" | "camera";

export default function AIInput({ user, customers, products, onRefreshDB }: AIInputProps) {
  const [activeMode, setActiveMode] = useState<ModeTab>("write");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  
  // Parse state
  const [parsedSuggestion, setParsedSuggestion] = useState<ParsedAISuggestion | null>(null);
  
  // Edited values state (if user wishes to modify before saving)
  const [editedCustomer, setEditedCustomer] = useState("");
  const [editedAmount, setEditedAmount] = useState<number>(0);
  const [editedProduct, setEditedProduct] = useState("");
  const [editedQuantity, setEditedQuantity] = useState("");
  const [editedPrice, setEditedPrice] = useState<number>(0);
  const [editedIsNewProduct, setEditedIsNewProduct] = useState(false);
  const [editedType, setEditedType] = useState<string>("credit");
  
  const [saveLoading, setSaveLoading] = useState(false);
  const [savedReceipt, setSavedReceipt] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // AI Camera OCR Scanner state
  const [billImage, setBillImage] = useState<string | null>(null);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrResult, setOcrResult] = useState<any | null>(null);
  const [scannedCustomerName, setScannedCustomerName] = useState("");
  const [bulkSaveSuccess, setBulkSaveSuccess] = useState(false);

  // Live Camera state
  const [isStreaming, setIsStreaming] = useState(false);
  const [cameraType, setCameraType] = useState<"bill" | "barcode">("bill");
  const [barcodeResult, setBarcodeResult] = useState<any | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [hasTorch, setHasTorch] = useState(false);
  const [flashEnabled, setFlashEnabled] = useState(false);
  const [autoFlash, setAutoFlash] = useState(true);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");

  const [isListening, setIsListening] = useState(false);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      // @ts-ignore
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (SpeechRecognition) {
        recognitionRef.current = new SpeechRecognition();
        recognitionRef.current.continuous = false;
        recognitionRef.current.interimResults = true;
        recognitionRef.current.lang = 'hi-IN';

        recognitionRef.current.onstart = () => {
          setIsListening(true);
          setError("");
        };

        recognitionRef.current.onresult = (event: any) => {
          let currentTranscript = '';
          for (let i = event.resultIndex; i < event.results.length; ++i) {
            currentTranscript += event.results[i][0].transcript;
          }
          setQuery(currentTranscript);
        };

        recognitionRef.current.onerror = (event: any) => {
          console.error('Speech recognition error', event.error);
          setIsListening(false);
          if (event.error === 'not-allowed') {
            setError("कृपया माइक्रोफोन की अनुमति दें (Please allow microphone access).");
          } else if (event.error !== 'no-speech') {
            setError("आवाज़ पहचानने में समस्या आई: " + event.error);
          }
        };

        recognitionRef.current.onend = () => {
          setIsListening(false);
        };
      }
    }
  }, []);

  const toggleListening = () => {
    if (isListening) {
      recognitionRef.current?.stop();
    } else {
      if (!recognitionRef.current) {
        setError("आपका ब्राउज़र बोलकर टाइप करने की सुविधा सपोर्ट नहीं करता। (Speech Recognition not supported)");
        return;
      }
      setQuery("");
      try {
        recognitionRef.current.start();
      } catch (e) {
        console.error("Speech recognition start error", e);
      }
    }
  };

  useEffect(() => {
    return () => {
      if (stream) {
        stream.getTracks().forEach(track => track.stop());
      }
    };
  }, [stream]);

  // Auto zoom for better barcode detection
  useEffect(() => {
    if (stream) {
      try {
        const track = stream.getVideoTracks()[0];
        const capabilities = typeof track.getCapabilities === "function" ? track.getCapabilities() : {} as any;
        if (capabilities.zoom) {
          // Barcode requires closer zoom for better macro detection, bill requires wider angle
          const zoomValue = cameraType === "barcode" 
            ? Math.min(2.5, capabilities.zoom.max || 2) 
            : (capabilities.zoom.min || 1);
            
          track.applyConstraints({
            advanced: [{ zoom: zoomValue }]
          } as any).catch((e: any) => console.warn("Zoom constraint failed", e));
        }
      } catch (e) {
        console.warn("Could not apply zoom", e);
      }
    }
  }, [cameraType, stream]);

  // Sound effect generator using native Web Audio API
  const playBeep = () => {
    try {
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const oscillator = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();
      
      oscillator.type = "sine";
      oscillator.frequency.value = 880; // satisfying high-pitch beep
      gainNode.gain.setValueAtTime(0, audioCtx.currentTime);
      gainNode.gain.linearRampToValueAtTime(0.3, audioCtx.currentTime + 0.05);
      gainNode.gain.linearRampToValueAtTime(0, audioCtx.currentTime + 0.2);
      
      oscillator.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      
      oscillator.start();
      oscillator.stop(audioCtx.currentTime + 0.2);
    } catch (e) {
      console.warn("Audio Context beep error:", e);
    }
  };

  useEffect(() => {
    navigator.mediaDevices.enumerateDevices().then(deviceInfos => {
      const videoDevices = deviceInfos.filter(d => d.kind === 'videoinput');
      setDevices(videoDevices);
    }).catch(err => console.error("Error enumerating devices:", err));
  }, []);

  const startCamera = async (deviceIdToUse?: string) => {
    setError("");
    setBarcodeResult(null);
    setHasTorch(false);
    setFlashEnabled(false);
    setAutoFlash(true);
    
    // Stop existing stream if any before starting new one
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
    }

    try {
      const idToUse = deviceIdToUse || selectedDeviceId;
      const constraints: MediaStreamConstraints = {
        video: idToUse ? { 
          deviceId: { exact: idToUse },
          width: { ideal: 1920, min: 1280 },
          height: { ideal: 1080, min: 720 },
          // @ts-ignore
          advanced: [{ focusMode: "continuous" }]
        } : {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920, min: 1280 },
          height: { ideal: 1080, min: 720 },
          // @ts-ignore
          advanced: [{ focusMode: "continuous" }]
        }
      };
      
      // Request media stream
      const mediaStream = await navigator.mediaDevices.getUserMedia(constraints);
      setStream(mediaStream);
      setIsStreaming(true);
      
      // If we didn't specify a device ID, try to update it to the one that was selected
      if (!idToUse && mediaStream.getVideoTracks().length > 0) {
        setSelectedDeviceId(mediaStream.getVideoTracks()[0].getSettings().deviceId || "");
      }
      
      // Wait for ref to bind
      setTimeout(async () => {
        if (videoRef.current) {
          videoRef.current.srcObject = mediaStream;
          
          try {
            const track = mediaStream.getVideoTracks()[0];
            const capabilities = typeof track.getCapabilities === "function" ? track.getCapabilities() : {} as any;
            
            if (capabilities.torch) {
              setHasTorch(true);
            }
            
            // Check if focusMode is supported and apply continuous autofocus
            if (capabilities.focusMode && capabilities.focusMode.includes("continuous")) {
              await track.applyConstraints({
                advanced: [{ focusMode: "continuous" }]
              } as any);
            }
          } catch (e) {
            console.warn("Could not apply advanced focus constraints", e);
          }
        }
      }, 100);
    } catch (err: any) {
      console.error("Camera error:", err);
      setError("कैमरा चालू करने में असमर्थ। कृपया कैमरा परमिशन (Permission) दें। " + err.message);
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
      setAutoFlash(false); // Manual override disables auto
    } catch (e) {
      console.warn("Could not toggle flash", e);
    }
  };

  // Auto-flash darkness detection
  useEffect(() => {
    let animationFrameId: number;
    let lastCheck = Date.now();
    
    const checkDarkness = () => {
      if (!isStreaming || !videoRef.current || !hasTorch || !autoFlash || !stream) return;
      
      const now = Date.now();
      if (now - lastCheck > 1000) { // Check every 1 second
        lastCheck = now;
        try {
          const video = videoRef.current;
          if (video.videoWidth === 0) return; // Not ready
          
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
              const brightness = (r * 299 + g * 587 + b * 114) / 1000;
              totalBrightness += brightness;
            }
            const avgBrightness = totalBrightness / (canvas.width * canvas.height);
            
            // Threshold for darkness
            const isDark = avgBrightness < 50; 
            
            if (isDark && !flashEnabled) {
               const track = stream.getVideoTracks()[0];
               track.applyConstraints({ advanced: [{ torch: true }] } as any).then(() => setFlashEnabled(true)).catch(() => {});
            } else if (!isDark && flashEnabled) {
               const track = stream.getVideoTracks()[0];
               track.applyConstraints({ advanced: [{ torch: false }] } as any).then(() => setFlashEnabled(false)).catch(() => {});
            }
          }
        } catch (e) {
          // ignore
        }
      }
      animationFrameId = requestAnimationFrame(checkDarkness);
    };
    
    if (isStreaming && hasTorch && autoFlash && stream) {
      animationFrameId = requestAnimationFrame(checkDarkness);
    }
    
    return () => {
      if (animationFrameId) cancelAnimationFrame(animationFrameId);
    };
  }, [isStreaming, stream, hasTorch, autoFlash, flashEnabled]);

  const stopCamera = () => {
    if (stream) {
      if (flashEnabled) {
        try {
           const track = stream.getVideoTracks()[0];
           track.applyConstraints({ advanced: [{ torch: false }] } as any).catch(() => {});
        } catch (e) {}
      }
      stream.getTracks().forEach(track => track.stop());
      setStream(null);
    }
    setIsStreaming(false);
    setFlashEnabled(false);
  };

  const captureFrame = () => {
    if (!videoRef.current) return null;
    try {
      const video = videoRef.current;
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/jpeg");
        return dataUrl;
      }
    } catch (err) {
      console.error("Failed to capture video frame:", err);
    }
    return null;
  };

  const handleCaptureAndScanBill = async () => {
    const dataUrl = captureFrame();
    if (!dataUrl) {
      setError("कैमरा फ्रेम कैप्चर करने में त्रुटि आई।");
      return;
    }
    setBillImage(dataUrl);
    stopCamera();
    
    // Auto initiate scan for superior UX!
    setOcrLoading(true);
    setError("");
    setOcrResult(null);
    try {
      const data = await scanBillPhoto(dataUrl);
      setOcrResult(data);
      setScannedCustomerName(data.customerName || "दिनेश वर्मा");
    } catch (err: any) {
      console.error(err);
      setError("पर्ची स्कैन करने में समस्या आई। " + err.message);
    } finally {
      setOcrLoading(false);
    }
  };

  const [barcodeVerification, setBarcodeVerification] = useState<any | null>(null);

  const handleBarcodeScan = () => {
    if (ocrLoading) return;
    if (!videoRef.current) return;
    setOcrLoading(true);
    setBarcodeResult(null);
    setBarcodeVerification(null);
    setError("");

    const processBarcode = async (barcode: string) => {
        playBeep();
        
        try {
          // Look up locally first by barcode string if it exists in local product types (assuming they might have a barcode field in future)
          let localProd = products.find((p: any) => p.barcode === barcode);
          let productName = "";
          let price = 50;

          if (localProd) {
              productName = localProd.name;
              price = localProd.price;
              setBarcodeResult({ ...localProd, quantity: 1, isReal: true, barcode });
          } else {
              // Fetch from Open Food Facts API
              logMarketResearch('scan_barcode', { barcode });
              logMarketResearch('scan_barcode', { barcode });
          const response = await fetch(`https://world.openfoodfacts.org/api/v2/product/${barcode}.json`);
              const data = await response.json();
              
              productName = "अज्ञात उत्पाद (Unknown Product)";
              price = Math.floor(Math.random() * (250 - 10) + 10);
              
              if (data && data.product) {
                  productName = data.product.product_name || data.product.generic_name || data.product.brands || productName;
              }
              
              setBarcodeResult({
                  name: productName,
                  barcode: barcode,
                  price: price, // Mock price since open food facts doesn't have prices
                  unit: "piece",
                  quantity: 1,
                  isReal: false
              });
          }

          // Trigger Visual Anomaly Detection!
          const frame = captureFrame();
          if (frame && productName) {
            verifyBarcodeVisual(frame, productName, barcode)
              .then(res => setBarcodeVerification(res))
              .catch(err => console.warn("Visual verification failed", err));
          }
        } catch (apiErr) {
          console.warn("OpenFoodFacts API error:", apiErr);
          setBarcodeResult({
              name: "स्कैन किया गया उत्पाद (Scanned Product)",
              barcode: barcode,
              price: 50,
              unit: "piece",
              quantity: 1,
              isReal: false
          });
        } finally {
          setOcrLoading(false);
        }
    };

    // Use ML Kit / Native BarcodeDetector if available for max speed/accuracy
    // @ts-ignore
    if ('BarcodeDetector' in window) {
      // @ts-ignore
      const barcodeDetector = new window.BarcodeDetector();
      let found = false;
      
      const detect = async () => {
        if (!videoRef.current || found || cameraType !== 'barcode') return;
        if (videoRef.current.readyState < 2 || videoRef.current.videoWidth === 0 || videoRef.current.videoHeight === 0) {
          requestAnimationFrame(detect);
          return;
        }
        try {
          const barcodes = await barcodeDetector.detect(videoRef.current);
          if (barcodes.length > 0) {
            found = true;
            processBarcode(barcodes[0].rawValue);
          } else {
            requestAnimationFrame(detect);
          }
        } catch (e) {
          console.error("BarcodeDetector error", e);
          fallbackZxing();
        }
      };
      detect();
    } else {
      fallbackZxing();
    }

    function fallbackZxing() {
      const codeReader = new BrowserMultiFormatReader();
      codeReader.decodeFromVideoElementContinuously(videoRef.current!, async (result, err) => {
        if (result) {
          codeReader.reset();
          processBarcode(result.getText());
        }
      });
    }
  };

  // Auto start barcode scanning
  useEffect(() => {
    if (activeMode === "camera" && cameraType === "barcode" && isStreaming && !ocrLoading && !barcodeResult) {
      handleBarcodeScan();
    }
  }, [activeMode, cameraType, isStreaming]);

  const handleSaveBarcodeSale = async () => {
    if (!barcodeResult) return;
    setSaveLoading(true);
    setError("");
    try {
      let productObj = products.find(p => 
        p.name.toLowerCase().includes(barcodeResult.name.toLowerCase()) || 
        barcodeResult.name.toLowerCase().includes(p.name.toLowerCase())
      );

      if (!productObj) {
        productObj = await addProduct(
          barcodeResult.name,
          10,
          barcodeResult.unit,
          barcodeResult.price,
          Math.round(barcodeResult.price * 0.8),
          5,
          barcodeResult.barcode
        );
      }
      
      const qty = barcodeResult.quantity || 1;
      const totalAmount = barcodeResult.price * qty;

      // Decrement stock
      await adjustStock(productObj.id, qty, "out", "बारकोड स्कैनर द्वारा तुरंत बिक्री");
      onRefreshDB();
      
      const receipt = `*श्री गणेश किराना स्टोर*\n*बारकोड क्विक सेल रसीद*\n--------------------------------\nसामान: ${barcodeResult.name}\nमात्रा: ${qty} ${barcodeResult.unit}\nकीमत: ${formatRupees(barcodeResult.price)}\n--------------------------------\n*कुल बिक्री राशि: ${formatRupees(totalAmount)}*\nधन्यवाद!`;
      setSavedReceipt(receipt);
      setBarcodeResult(null);
      stopCamera();
    } catch (err: any) {
      console.error(err);
      setError("बारकोड बिक्री सहेजने में त्रुटि: " + err.message);
    } finally {
      setSaveLoading(false);
    }
  };

  const handleAddBarcodeInventory = async () => {
    if (!barcodeResult) return;
    setSaveLoading(true);
    setError("");
    try {
      let productObj = products.find(p => 
        p.name.toLowerCase().includes(barcodeResult.name.toLowerCase()) || 
        barcodeResult.name.toLowerCase().includes(p.name.toLowerCase()) ||
        p.barcode === barcodeResult.barcode
      );

      if (!productObj) {
        productObj = await addProduct(
          barcodeResult.name,
          10,
          barcodeResult.unit,
          barcodeResult.price,
          Math.round(barcodeResult.price * 0.8),
          5,
          barcodeResult.barcode 
        );
      }
      
      const qty = barcodeResult.quantity || 1;

      // Increment stock
      await adjustStock(productObj.id, qty, "in", "बारकोड स्कैनर द्वारा इन्वेंट्री में जोड़ा गया");
      onRefreshDB();
      
      const receipt = `*श्री गणेश किराना स्टोर*\n*बारकोड इन्वेंट्री रसीद*\n--------------------------------\nसामान: ${barcodeResult.name}\nमात्रा: ${qty} ${barcodeResult.unit} (इन्वेंट्री में जोड़ा गया)\n--------------------------------\nधन्यवाद!`;
      setSavedReceipt(receipt);
      setBarcodeResult(null);
      stopCamera();
    } catch (err: any) {
      console.error(err);
      setError("इन्वेंट्री सहेजने में त्रुटि: " + err.message);
    } finally {
      setSaveLoading(false);
    }
  };
  // Parse action via server-side Gemini
  const handleAISubmit = async (e?: FormEvent, customQuery?: string) => {
    if (e) e.preventDefault();
    const queryToSubmit = customQuery || query;
    if (!queryToSubmit.trim()) return;

    setLoading(true);
    setError("");
    setParsedSuggestion(null);
    setSavedReceipt(null);

    try {
      const result = await parseAIMunim(queryToSubmit, user?.businessConfig);
      setParsedSuggestion(result);
      
      // Initialize edit fields
      setEditedCustomer(result.customer || "");
      setEditedAmount(result.amount || 0);
      setEditedProduct(result.product || "");
      setEditedQuantity(result.quantity || "");
      setEditedPrice(result.price || 0);
      setEditedIsNewProduct(result.isNewProduct || false);
      setEditedType(result.type);
    } catch (err: any) {
      console.error(err);
      setError("AI मुनीम समझने में असमर्थ रहा। कृपया फिर से स्पष्ट शब्दों में लिखें। " + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSelectSample = (sample: string) => {
    setQuery(sample);
    handleAISubmit(undefined, sample);
  };

  // Save parsed transaction to database
  const handleSaveTransaction = async () => {
    if (saveLoading) return;
    setSaveLoading(true);
    setError("");

    try {
      if (editedType === "credit" || editedType === "payment") {
        if (!editedCustomer) {
          throw new Error("ग्राहक का नाम होना आवश्यक है।");
        }

        // Try to find a matching customer in database
        let customerObj = customers.find(c => 
          c.name.toLowerCase().includes(editedCustomer.toLowerCase()) || 
          editedCustomer.toLowerCase().includes(c.name.toLowerCase())
        );

        // If customer doesn't exist, auto create them!
        if (!customerObj) {
          customerObj = await addCustomer(editedCustomer, "", 0);
        }

        let finalProductName = editedProduct;
        if (editedProduct && editedType === "credit") {
          let productObj = products.find(p => 
            p.name.toLowerCase().includes(editedProduct.toLowerCase()) || 
            editedProduct.toLowerCase().includes(p.name.toLowerCase())
          );

          if (!productObj) {
            // Auto create product
            const parsedQty = parseFloat(editedQuantity) || 1;
            const derivedPrice = editedPrice > 0 ? editedPrice : (editedAmount > 0 ? Math.round(editedAmount / parsedQty) : 100);
            productObj = await addProduct(
              editedProduct,
              0,
              editedQuantity.replace(/[0-9.\s]/g, "") || "piece",
              derivedPrice,
              Math.floor(derivedPrice * 0.8),
              10
            );
          }
          finalProductName = productObj.name;
          
          // Optionally adjust stock for this sale
          const parsedQty = parseFloat(editedQuantity) || 1;
          await adjustStock(
            productObj.id,
            parsedQty,
            "out",
            `उधारी बिक्री: ${customerObj.name}`
          );
        }

        // Write ledger transaction
        const response = await addTransaction(
          customerObj.id,
          editedAmount,
          editedType as 'credit' | 'payment',
          finalProductName,
          editedQuantity,
          `AI मुनीम द्वारा दर्ज: ${query || "कैमरा स्कैन"}`
        );

        // Calculate receipt text
        const totalPending = response.customer.balance;
        const receipt = `*दुकान: श्री गणेश किराना स्टोर*
*सौदा रसीद (DukaanMitra Receipt)*
--------------------------------
दिनांक: ${new Date().toLocaleDateString("en-IN", { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
ग्राहक: ${customerObj.name}
सौदा प्रकार: ${editedType === 'credit' ? 'उधारी (Credit)' : 'जमा/भुगतान (Payment)'}
${editedProduct ? `सामान: ${editedProduct} ${editedQuantity ? `(${editedQuantity})` : ''}\n` : ''}रकम: ${formatRupees(editedAmount)}
--------------------------------
*कुल बकाया (Balance): ${formatRupees(totalPending)}*
धन्यवाद! आपका दिन शुभ हो। 🙏`;

        setSavedReceipt(receipt);
      } else if (editedType === "stock_add" || editedType === "sale") {
        if (!editedProduct) {
          throw new Error("उत्पाद (Product) का नाम होना आवश्यक है।");
        }

        // Find product
        let productObj = products.find(p => 
          p.name.toLowerCase().includes(editedProduct.toLowerCase()) || 
          editedProduct.toLowerCase().includes(p.name.toLowerCase())
        );

        if (!productObj) {
          // Auto create product
          const parsedQty = parseFloat(editedQuantity) || 1;
          const derivedPrice = editedPrice > 0 ? editedPrice : (editedAmount > 0 ? Math.round(editedAmount / parsedQty) : 100);
          productObj = await addProduct(
            editedProduct,
            0,
            editedQuantity.replace(/[0-9.\s]/g, "") || "kg",
            derivedPrice, // guess price
            Math.floor(derivedPrice * 0.8), // guess cost
            10
          );
        }

        // Adjust stock
        const parsedQty = parseFloat(editedQuantity) || 1;
        await adjustStock(
          productObj.id,
          parsedQty,
          editedType === "stock_add" ? "in" : "out",
          `AI मुनीम स्टॉक एडजस्टमेंट`
        );

        const receipt = `*दुकान: श्री गणेश किराना स्टोर*
*स्टॉक अपडेट रसीद (DukaanMitra)*
--------------------------------
आइटम: ${productObj.name}
अपडेट: ${editedType === 'stock_add' ? 'स्टॉक जोड़ा गया (+)' : 'स्टॉक बेचा गया (-)'}
मात्रा: ${editedQuantity || '1 piece'}
धन्यवाद! आपका दिन शुभ हो। 🙏`;

        setSavedReceipt(receipt);
      } else {
        throw new Error("सौदा प्रकार अज्ञात है। कृपया सही प्रकार चुनें।");
      }

      onRefreshDB();
      setParsedSuggestion(null);
      setQuery("");
    } catch (err: any) {
      console.error(err);
      setError("डेटा सहेजने में त्रुटि: " + err.message);
    } finally {
      setSaveLoading(false);
    }
  };

  // Image upload handler for AI Camera Scanner
  const handleImageChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setError("");
    setOcrResult(null);
    setBulkSaveSuccess(false);
    const reader = new FileReader();
    reader.onloadend = () => {
      setBillImage(reader.result as string);
    };
    reader.readAsDataURL(file);
  };

  const handleScanBill = async () => {
    if (!billImage) return;
    setOcrLoading(true);
    setError("");
    setOcrResult(null);

    try {
      const data = await scanBillPhoto(billImage);
      setOcrResult(data);
      setScannedCustomerName(data.customerName || "दिनेश वर्मा");
    } catch (err: any) {
      console.error(err);
      setError("बिल स्कैन करने में समस्या आई। " + err.message);
    } finally {
      setOcrLoading(false);
    }
  };

  const handleBulkUpdateDB = async () => {
    if (!ocrResult || !ocrResult.products) return;
    setSaveLoading(true);
    setError("");

    try {
      // Find or create customer
      const custName = scannedCustomerName.trim() || "अज्ञात ग्राहक";
      let customerObj = customers.find(c => 
        c.name.toLowerCase().includes(custName.toLowerCase()) || 
        custName.toLowerCase().includes(c.name.toLowerCase())
      );

      if (!customerObj) {
        customerObj = await addCustomer(custName, "", 0);
      }

      // Add transaction for the bill total as a credit / udhaari purchase
      const billTotal = ocrResult.totalBillAmount || 0;
      await addTransaction(
        customerObj.id,
        billTotal,
        "credit",
        ocrResult.products.map((p: any) => p.name).join(", "),
        `${ocrResult.products.length} items`,
        `AI कैमरा स्कैन रसीद`
      );

      // Decrement inventory stock for each product detected!
      for (const prod of ocrResult.products) {
        let productObj = products.find(p => 
          p.name.toLowerCase().includes(prod.name.toLowerCase()) || 
          prod.name.toLowerCase().includes(p.name.toLowerCase())
        );

        if (!productObj) {
          // Auto create missing inventory
          productObj = await addProduct(
            prod.name,
            0,
            prod.unit || "piece",
            prod.price || 40,
            Math.round((prod.price || 40) * 0.8),
            5
          );
        }

        // Adjust stock down as a sale
        const qty = Number(prod.quantity) || 1;
        await adjustStock(
          productObj.id,
          qty,
          "out",
          `कैमरा बिल सेल`
        );
      }

      onRefreshDB();
      setBulkSaveSuccess(true);
      alert("सफलतापूर्वक ग्राहक खाता उधारी और इन्वेंट्री स्टॉक सिंक अपडेट हो गया है! 🛒📦");
    } catch (err: any) {
      console.error(err);
      setError("बल्क सेव करने में समस्या: " + err.message);
    } finally {
      setSaveLoading(false);
    }
  };

  const handleCopyReceipt = () => {
    if (!savedReceipt) return;
    navigator.clipboard.writeText(savedReceipt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleShareReceipt = () => {
    if (!savedReceipt) return;
    const shareText = encodeURIComponent(savedReceipt);
    window.open(`https://api.whatsapp.com/send?text=${shareText}`, "_blank");
  };

  return (
    <div className="space-y-6 font-hindi max-w-4xl mx-auto pb-12 select-none">
      
      {/* Introduction Banner Card */}
      <div className="bg-gradient-to-r from-emerald-950 to-teal-950 text-white rounded-3xl p-5 border border-emerald-500/20 shadow-xl relative overflow-hidden">
        <div className="absolute top-0 right-0 -mr-12 -mt-12 w-48 h-48 rounded-full bg-emerald-500/10 blur-2xl" />
        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
          <div className="p-3 bg-emerald-600 rounded-2xl border border-emerald-400/40 shadow-lg shrink-0">
            <Sparkles className="w-7 h-7 text-emerald-50 animate-bounce" />
          </div>
          <div>
            <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight font-brand-title text-emerald-100 flex items-center gap-2">
              डिजिटल मुनीम AI सहायक
            </h2>
            <p className="text-emerald-300 text-xs sm:text-sm mt-0.5">
              "लिखें, बोलें, या पर्ची का फोटो स्कैन करें!" आपके दुकान की संपूर्ण उधारी और स्टॉक का AI प्रबंधक।
            </p>
          </div>
        </div>
      </div>

      {/* Mode Switches */}
      <div className="flex bg-slate-200 p-1.5 rounded-2xl max-w-md">
        <button
          onClick={() => { setActiveMode("write"); setError(""); }}
          className={`flex-1 py-3 text-sm font-extrabold rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer ${
            activeMode === "write" ? "bg-white text-emerald-900 shadow-md" : "text-slate-600 hover:text-slate-800"
          }`}
        >
          <Mic className="w-4 h-4" /> लिखें या बोलें (AI Text)
        </button>
        <button
          onClick={() => { setActiveMode("camera"); setError(""); }}
          className={`flex-1 py-3 text-sm font-extrabold rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer ${
            activeMode === "camera" ? "bg-white text-emerald-900 shadow-md" : "text-slate-600 hover:text-slate-800"
          }`}
        >
          <Camera className="w-4 h-4" /> AI कैमरा स्कैन (OCR Bill)
        </button>
      </div>

      {/* Tab 1: Written Voice AI Form */}
      {activeMode === "write" && (
        <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-md space-y-6">
          <form onSubmit={(e) => handleAISubmit(e)} className="space-y-3">
            <label className="block text-slate-700 text-sm sm:text-base font-bold">
              सौदा या लेनदेन लिखें (जैसे: "राहुल 500 चीनी उधारी" या "अमित 1000 रुपये जमा")
            </label>
            <div className="relative flex items-center">
              <input
                type="text"
                required
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                disabled={loading}
                placeholder="यहाँ टाइप करें... या माइक बटन दबाकर बोलें"
                className="block w-full pl-5 pr-[8.5rem] py-4 bg-slate-50 border-2 border-slate-200 rounded-2xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-emerald-600 focus:bg-white text-base sm:text-lg tracking-wide transition-all font-medium"
              />
              <div className="absolute right-2 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={toggleListening}
                  className={`p-2.5 rounded-xl transition-all cursor-pointer shadow-sm ${
                    isListening 
                      ? "bg-rose-500 text-white animate-pulse" 
                      : "bg-slate-200 text-slate-600 hover:bg-slate-300"
                  }`}
                  title="बोलकर टाइप करें"
                >
                  <Mic className="w-5 h-5" />
                </button>
                <button
                  type="submit"
                  disabled={loading || !query.trim()}
                  className="px-5 py-2 bg-gradient-to-r from-emerald-600 to-emerald-500 hover:opacity-90 disabled:opacity-50 text-white font-bold rounded-xl shadow-md flex items-center gap-1.5 transition-all text-sm cursor-pointer"
                >
                  {loading ? "समझ रहा है..." : "बताएं"}
                  {!loading && <ArrowRight className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </form>

          {/* Sample quick actions chips */}
          <div className="space-y-2">
            <p className="text-xs font-bold text-slate-500 uppercase flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5 text-emerald-600" /> जल्दी सीखने के लिए क्लिक करें (Examples)
            </p>
            <div className="flex flex-wrap gap-1.5">
              {voiceQueriesFallback.map((sample, idx) => (
                <button
                  key={idx}
                  onClick={() => handleSelectSample(sample)}
                  disabled={loading}
                  className="px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-100 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1 cursor-pointer"
                >
                  ⚡ "{sample}"
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div className="bg-rose-50 border border-rose-200 text-rose-700 rounded-2xl p-4 flex items-start gap-2.5">
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <p className="text-xs sm:text-sm">{error}</p>
            </div>
          )}
        </div>
      )}

      {/* Tab 2: AI Camera Bill OCR Scanner */}
      {activeMode === "camera" && (
        <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-md space-y-6">
          <div className="text-center max-w-md mx-auto space-y-2">
            <h3 className="text-lg font-bold text-slate-800 flex items-center justify-center gap-1.5">
              📸 AI लाइव स्कैन और बारकोड (Live Scanner)
            </h3>
            <p className="text-xs text-slate-500">
              हाथ से बनी उधारी पर्ची, थोक रसीद, या सामान के बारकोड को सीधे अपने मोबाइल कैमरे से लाइव स्कैन करें।
            </p>
          </div>

          {/* Sub Tab: Live Stream Camera vs File Upload */}
          <div className="flex gap-2 p-1 bg-slate-100 rounded-xl max-w-sm mx-auto">
            <button
              type="button"
              onClick={() => { stopCamera(); setIsStreaming(false); setBarcodeResult(null); setError(""); }}
              className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
                !isStreaming ? "bg-white text-emerald-900 shadow-sm" : "text-slate-600 hover:text-slate-800"
              }`}
            >
              📂 फ़ाइल अपलोड
            </button>
            <button
              type="button"
              onClick={() => { startCamera(); }}
              className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 ${
                isStreaming ? "bg-white text-emerald-900 shadow-sm" : "text-slate-600 hover:text-slate-800"
              }`}
            >
              <Video className="w-3.5 h-3.5 text-emerald-600" /> 🎥 लाइव कैमरा
            </button>
          </div>

          {/* Camera type switches ONLY when streaming */}
          {isStreaming && (
            <div className="flex justify-center gap-3 border-b border-slate-100 pb-3">
              <button
                type="button"
                onClick={() => { setCameraType("bill"); setBarcodeResult(null); setError(""); }}
                className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-all border ${
                  cameraType === "bill"
                    ? "bg-emerald-50 text-emerald-800 border-emerald-300 shadow-sm"
                    : "bg-white text-slate-600 border-slate-200"
                }`}
              >
                📄 पर्ची स्कैन (Bill Snap)
              </button>
              <button
                type="button"
                onClick={() => { setCameraType("barcode"); setBarcodeResult(null); setError(""); }}
                className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-all border ${
                  cameraType === "barcode"
                    ? "bg-emerald-50 text-emerald-800 border-emerald-300 shadow-sm"
                    : "bg-white text-slate-600 border-slate-200"
                }`}
              >
                █║▌║ बारकोड स्कैनर (Barcode)
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
            {/* Camera / Upload Panel */}
            <div className="space-y-4">
              {isStreaming ? (
                /* Live Camera Stream Block */
                <div className="relative bg-black rounded-3xl overflow-hidden shadow-2xl border-4 border-slate-900 aspect-video md:aspect-[4/3] flex items-center justify-center">
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className="w-full h-full object-cover"
                  />
                  
                  {hasTorch && (
                    <button
                      type="button"
                      onClick={toggleFlash}
                      className="absolute top-4 right-4 z-10 p-2.5 bg-black/60 hover:bg-black/80 text-white rounded-full transition-all"
                      title="फ्लैश (Flashlight)"
                    >
                      {flashEnabled ? (
                        <Flashlight className="w-5 h-5 text-amber-400" />
                      ) : (
                        <FlashlightOff className="w-5 h-5 text-slate-300" />
                      )}
                    </button>
                  )}

                  {/* Red Laser Scanning line & frame overlay for Barcode */}
                  {cameraType === "barcode" && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center">
                      <div className="w-56 h-32 border-2 border-emerald-400 rounded-2xl relative flex items-center justify-center">
                        {/* Glowing corners */}
                        <div className="absolute -top-1 -left-1 w-4 h-4 border-t-4 border-l-4 border-emerald-400 rounded-tl" />
                        <div className="absolute -top-1 -right-1 w-4 h-4 border-t-4 border-r-4 border-emerald-400 rounded-tr" />
                        <div className="absolute -bottom-1 -left-1 w-4 h-4 border-b-4 border-l-4 border-emerald-400 rounded-bl" />
                        <div className="absolute -bottom-1 -right-1 w-4 h-4 border-b-4 border-r-4 border-emerald-400 rounded-br" />
                        
                        {/* Red Laser Line */}
                        <div className="w-full h-0.5 bg-rose-500 shadow-[0_0_8px_#f43f5e] animate-bounce absolute" />
                        
                        <span className="text-[10px] bg-slate-900/80 px-2 py-0.5 rounded text-white absolute bottom-2 font-mono">
                          PLACE BARCODE HERE
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Document scanning green guide frame for Bill */}
                  {cameraType === "bill" && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center p-6">
                      <div className="w-full h-full border-2 border-dashed border-emerald-400 rounded-2xl relative">
                        <div className="absolute top-2 left-2 bg-emerald-950/80 px-2 py-1 rounded text-[10px] text-emerald-400 font-bold flex items-center gap-1">
                          <ScanLine className="w-3.5 h-3.5 animate-pulse" /> पर्ची गाइड फ्रेम
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Top quick controls */}
                  <div className="absolute top-3 right-3 flex gap-2">
                    {devices.length > 1 && (
                      <select 
                        value={selectedDeviceId}
                        onChange={(e) => {
                          setSelectedDeviceId(e.target.value);
                          startCamera(e.target.value);
                        }}
                        className="bg-slate-900/80 text-white text-xs px-2 py-1.5 rounded-lg focus:outline-none max-w-[120px] truncate"
                      >
                        {devices.map((d, i) => (
                          <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      onClick={stopCamera}
                      className="p-2.5 bg-slate-900/80 hover:bg-rose-600 text-white rounded-full transition-all cursor-pointer"
                      title="कैमरा बंद करें"
                    >
                      <VideoOff className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ) : (
                /* Static File Upload Selector */
                <div className="border-2 border-dashed border-emerald-300 rounded-2xl p-6 bg-slate-55/40 text-center flex flex-col items-center justify-center relative min-h-[220px]">
                  {billImage ? (
                    <div className="space-y-3 w-full">
                      <img
                        src={billImage}
                        alt="Uploaded Receipt"
                        className="max-h-48 mx-auto rounded-xl object-contain border shadow-md"
                      />
                      <div className="flex gap-2 justify-center">
                        <button
                          onClick={() => { setBillImage(null); setOcrResult(null); }}
                          className="p-2 bg-rose-50 text-rose-600 rounded-lg hover:bg-rose-100 text-xs font-bold transition-all flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" /> हटाएँ
                        </button>
                      </div>
                    </div>
                  ) : (
                    <label className="cursor-pointer flex flex-col items-center justify-center space-y-2.5 w-full h-full py-6">
                      <Upload className="w-10 h-10 text-emerald-600 animate-pulse" />
                      <span className="text-sm font-bold text-slate-700">पर्ची का फोटो या बिल अपलोड करें</span>
                      <span className="text-[11px] text-slate-400">PNG, JPG फ़ाइल • अधिकतम 5 MB</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleImageChange}
                        className="hidden"
                      />
                    </label>
                  )}
                </div>
              )}

              {/* Action Buttons underneath based on selection */}
              {isStreaming ? (
                cameraType === "bill" ? (
                  <button
                    onClick={handleCaptureAndScanBill}
                    disabled={ocrLoading}
                    className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold rounded-xl shadow-md flex items-center justify-center gap-2 text-base cursor-pointer transition-all active:scale-98"
                  >
                    {ocrLoading ? (
                      <>
                        <RefreshCw className="w-5 h-5 animate-spin" />
                        पर्ची स्कैन कर रहे हैं...
                      </>
                    ) : (
                      <>
                        <Camera className="w-5 h-5" />
                        📸 पर्ची की फोटो खींचें और स्कैन करें
                      </>
                    )}
                  </button>
                ) : (
                  <button
                    disabled={true}
                    className="w-full py-3.5 bg-rose-600 opacity-90 text-white font-extrabold rounded-xl shadow-md flex items-center justify-center gap-2 text-base cursor-not-allowed transition-all"
                  >
                    {ocrLoading ? (
                      <>
                        <RefreshCw className="w-5 h-5 animate-spin" />
                        बारकोड प्रोसेस हो रहा है...
                      </>
                    ) : (
                      <>
                        <Zap className="w-5 h-5 text-amber-300 animate-pulse" />
                        █║▌ ऑटो-स्कैनर चालू है... बारकोड कैमरे के सामने लाएं
                      </>
                    )}
                  </button>
                )
              ) : (
                billImage && !ocrResult && (
                  <button
                    onClick={handleScanBill}
                    disabled={ocrLoading}
                    className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold rounded-xl shadow-md flex items-center justify-center gap-2 text-base cursor-pointer transition-all active:scale-98"
                  >
                    {ocrLoading ? (
                      <>
                        <RefreshCw className="w-5 h-5 animate-spin" />
                        सदाशिव मुनीम स्कैन कर रहे हैं...
                      </>
                    ) : (
                      <>
                        <Camera className="w-5 h-5" />
                        AI कैमरा से बिल स्कैन करें
                      </>
                    )}
                  </button>
                )
              )}
            </div>

            {/* Results Extracted Panel */}
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 min-h-[220px]">
              <h4 className="text-sm font-bold text-slate-700 uppercase tracking-wider mb-3 flex items-center gap-1.5">
                🎯 स्कैन परिणाम (Live Scan Result)
              </h4>

              {ocrLoading && (
                <div className="flex flex-col items-center justify-center py-10 space-y-3">
                  <div className="w-12 h-12 rounded-full border-4 border-emerald-100 border-t-emerald-600 animate-spin" />
                  <p className="text-xs text-slate-500 font-bold animate-pulse">AI कैमरे के फोटो का विश्लेषण कर रहा है...</p>
                </div>
              )}

              {!ocrLoading && !ocrResult && !barcodeResult && (
                <div className="text-center py-12 text-slate-400 text-xs">
                  {isStreaming 
                    ? `कैमरे के नीचे ${cameraType === 'bill' ? 'पर्ची' : 'सामान का बारकोड'} रखकर बटन दबाएं।` 
                    : 'फोटो अपलोड करके या "लाइव कैमरा" चालू करके स्कैन करें।'}
                </div>
              )}

              {/* Barcode Scanned Result Panel */}
              {barcodeResult && (
                <div className="space-y-4 font-hindi bg-rose-50/50 p-4 rounded-xl border border-rose-200">
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2 text-rose-800 text-xs font-bold">
                      <Check className="w-4 h-4 bg-emerald-600 text-white rounded-full p-0.5" />
                      सफलतापूर्वक बारकोड मिलान हुआ! (Barcode Match)
                    </div>
                    {barcodeVerification && (
                      <div className={`text-[11px] font-medium p-2.5 rounded-lg border ${
                        barcodeVerification.isMatch 
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200' 
                          : 'bg-rose-100 text-rose-800 border-rose-300 shadow-sm'
                      }`}>
                        <div className="flex items-center gap-1.5 font-bold mb-1">
                          {barcodeVerification.isMatch ? '✅ कैमरा AI वेरिफिकेशन: सुरक्षित' : '🚨 संभावित फ्रॉड अलर्ट (Fraud Alert)'}
                        </div>
                        <p>{barcodeVerification.reason}</p>
                      </div>
                    )}
                  </div>

                  <div className="space-y-3">
                    <div className="text-xs text-slate-500 flex justify-between items-center">
                      <span>बारकोड संख्या: <span className="font-mono text-slate-800 font-bold">{barcodeResult.barcode}</span></span>
                      {!barcodeResult.isReal && <span className="px-1.5 py-0.5 rounded text-[10px] bg-blue-100 text-blue-700 font-bold">नया उत्पाद</span>}
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-[10px] font-bold text-slate-500 uppercase">उत्पाद का नाम</label>
                      <input 
                        type="text" 
                        value={barcodeResult.name}
                        onChange={(e) => setBarcodeResult({...barcodeResult, name: e.target.value})}
                        className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-900 font-bold text-sm focus:outline-none focus:border-emerald-500"
                        placeholder="उत्पाद का नाम"
                      />
                    </div>
                    <div className="flex justify-between items-center text-xs gap-3">
                      <div className="flex-1 flex flex-col gap-1">
                        <label className="text-[10px] font-bold text-slate-500 uppercase">बिक्री कीमत (₹)</label>
                        <input 
                          type="number"
                          value={barcodeResult.price || ''}
                          onChange={(e) => setBarcodeResult({...barcodeResult, price: parseFloat(e.target.value) || 0})}
                          className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-emerald-800 font-extrabold text-sm focus:outline-none focus:border-emerald-500"
                          placeholder="0"
                        />
                      </div>
                      <div className="flex-1 flex flex-col gap-1">
                        <label className="text-[10px] font-bold text-slate-500 uppercase">मात्रा (Qty)</label>
                        <input 
                          type="number"
                          min="1"
                          value={barcodeResult.quantity || 1}
                          onChange={(e) => setBarcodeResult({...barcodeResult, quantity: parseInt(e.target.value) || 1})}
                          className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-900 font-bold text-sm focus:outline-none focus:border-emerald-500"
                          placeholder="1"
                        />
                      </div>
                      <div className="flex-1 flex flex-col gap-1">
                        <label className="text-[10px] font-bold text-slate-500 uppercase">इकाई (Unit)</label>
                        <input 
                          type="text"
                          value={barcodeResult.unit}
                          onChange={(e) => setBarcodeResult({...barcodeResult, unit: e.target.value})}
                          className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-900 font-bold text-sm focus:outline-none focus:border-emerald-500"
                          placeholder="piece, kg, etc."
                        />
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2 mt-4">
                    <button
                      onClick={handleSaveBarcodeSale}
                      disabled={saveLoading}
                      className="w-full py-3 bg-gradient-to-r from-emerald-600 to-emerald-500 text-white font-extrabold rounded-xl text-xs flex items-center justify-center gap-1.5 shadow hover:opacity-90 transition-all cursor-pointer"
                    >
                      <ShoppingCart className="w-4 h-4" /> {saveLoading ? "दर्ज हो रहा है..." : `बिक्री दर्ज करें (${barcodeResult.quantity || 1} x ${formatRupees(barcodeResult.price)})`}
                    </button>
                    <button
                      onClick={handleAddBarcodeInventory}
                      disabled={saveLoading}
                      className="w-full py-3 bg-white text-emerald-700 border-2 border-emerald-200 font-extrabold rounded-xl text-xs flex items-center justify-center gap-1.5 shadow-sm hover:bg-emerald-50 transition-all cursor-pointer"
                    >
                      <Upload className="w-4 h-4" /> {saveLoading ? "जोड़ रहे हैं..." : `इन्वेंट्री में ${barcodeResult.quantity || 1} यूनिट जोड़ें`}
                    </button>
                  </div>
                </div>
              )}

              {/* Bill OCR Scanned Result Panel */}
              {ocrResult && (
                <div className="space-y-4 font-hindi">
                  {/* Summary bubble */}
                  <div className="bg-emerald-50 border border-emerald-100 rounded-xl p-3 text-emerald-800 text-xs font-bold leading-relaxed">
                    🗣️ {ocrResult.hindiSummary || "पर्ची की डिटेल्स सफलतापूर्वक स्कैन हो गई है।"}
                  </div>

                  {/* Customer editing fields */}
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-500 font-bold block">ग्राहक का नाम (Customer Name)</label>
                    <input
                      type="text"
                      value={scannedCustomerName}
                      onChange={(e) => setScannedCustomerName(e.target.value)}
                      className="w-full text-slate-800 text-xs font-bold p-2 border border-slate-300 rounded-lg bg-white"
                      placeholder="ग्राहक का नाम"
                    />
                  </div>

                  {/* Products list table */}
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-500 font-bold block">सामान सूची (Items List)</label>
                    <div className="max-h-40 overflow-y-auto border border-slate-200 rounded-xl bg-white divide-y divide-slate-100">
                      {ocrResult.products?.map((prod: any, idx: number) => (
                        <div key={idx} className="p-2.5 flex justify-between items-center text-xs">
                          <div>
                            <span className="font-bold text-slate-800">{prod.name}</span>
                            <span className="text-[10px] text-slate-500 ml-1.5">({prod.quantity} {prod.unit || 'pc'} @ ₹{prod.price})</span>
                          </div>
                          <span className="font-extrabold text-emerald-700">₹{prod.total || (prod.quantity * prod.price)}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="flex justify-between items-center pt-2 border-t border-slate-200">
                    <span className="text-xs text-slate-500 font-bold">कुल बिल राशि (Total Amount):</span>
                    <span className="text-base font-black text-emerald-800">{formatRupees(ocrResult.totalBillAmount)}</span>
                  </div>

                  {/* Sync action button */}
                  {!bulkSaveSuccess ? (
                    <button
                      onClick={handleBulkUpdateDB}
                      disabled={saveLoading}
                      className="w-full mt-2 py-3 bg-gradient-to-r from-amber-500 to-amber-600 text-emerald-950 font-black rounded-xl text-sm flex items-center justify-center gap-1.5 shadow active:scale-98 transition-all cursor-pointer"
                    >
                      <ShoppingCart className="w-4 h-4" />
                      एक क्लिक में उधारी और स्टॉक सिंक करें
                    </button>
                  ) : (
                    <div className="w-full text-center py-3 bg-emerald-100 text-emerald-800 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5">
                      <Check className="w-4 h-4 font-bold" /> बहीखाता और स्टॉक सफलता से सिंक हो गया है!
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {error && (
            <div className="bg-rose-50 border border-rose-200 text-rose-700 rounded-2xl p-4 flex items-start gap-2.5">
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <p className="text-xs sm:text-sm">{error}</p>
            </div>
          )}
        </div>
      )}

      {/* AI Parsing Feedback / Understanding sheet */}
      <AnimatePresence>
        {parsedSuggestion && (
          <motion.div
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 10 }}
            className="bg-emerald-950 text-white rounded-3xl p-6 border-2 border-emerald-500/40 shadow-2xl space-y-6"
          >
            <div className="flex items-center justify-between border-b border-emerald-800 pb-4">
              <div className="flex items-center gap-2">
                <span className="p-1.5 bg-emerald-600 rounded-lg text-xs font-bold">AI</span>
                <h3 className="text-base sm:text-lg font-bold text-emerald-100">मुनीम का आंकलन (AI Understanding)</h3>
              </div>
              <span className="text-xs bg-emerald-900 px-2.5 py-1 rounded-full text-emerald-400 font-mono">
                विश्वास: {(parsedSuggestion.confidence * 100).toFixed(0)}%
              </span>
            </div>

            {/* Understanding Explanation Speech bubble */}
            <div className="bg-emerald-900/60 rounded-2xl p-4 border border-emerald-800 flex gap-3.5">
              <span className="text-2xl mt-0.5">🗣️</span>
              <div>
                <p className="text-emerald-200 text-[10px] font-bold uppercase tracking-wider">क्या समझा:</p>
                <p className="text-base sm:text-lg font-bold text-emerald-50 mt-0.5">"{parsedSuggestion.hindiExplanation}"</p>
              </div>
            </div>

            {/* Editable Action Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              
              {/* Type selector */}
              <div className="bg-emerald-900/30 border border-emerald-800 rounded-2xl p-4 space-y-1.5">
                <span className="text-[10px] text-emerald-400 font-bold uppercase block">सौदा का प्रकार</span>
                <select
                  value={editedType}
                  onChange={(e) => setEditedType(e.target.value)}
                  className="w-full bg-emerald-900 text-white font-bold p-2.5 rounded-xl border border-emerald-700 text-xs sm:text-sm focus:outline-none focus:border-emerald-500"
                >
                  <option value="credit">उधारी (Credit Ledger)</option>
                  <option value="payment">जमा/भुगतान (Payment Received)</option>
                  <option value="stock_add">स्टॉक जोड़ें (Add Inventory)</option>
                  <option value="sale">डायरेक्ट सेल (Inventory Sale)</option>
                </select>
              </div>

              {/* Customer / Product field */}
              <div className="bg-emerald-900/30 border border-emerald-800 rounded-2xl p-4 space-y-1.5">
                <span className="text-[10px] text-emerald-400 font-bold uppercase block">
                  {editedType === "stock_add" || editedType === "sale" ? "उत्पाद का नाम" : "ग्राहक का नाम"}
                </span>
                <input
                  type="text"
                  value={editedType === "stock_add" || editedType === "sale" ? editedProduct : editedCustomer}
                  onChange={(e) => {
                    if (editedType === "stock_add" || editedType === "sale") {
                      setEditedProduct(e.target.value);
                    } else {
                      setEditedCustomer(e.target.value);
                    }
                  }}
                  className="w-full bg-emerald-900 text-white font-bold p-2.5 rounded-xl border border-emerald-700 text-xs sm:text-sm focus:outline-none"
                  placeholder="नाम दर्ज करें"
                />
              </div>

              {/* Amount Field */}
              <div className="bg-emerald-900/30 border border-emerald-800 rounded-2xl p-4 space-y-1.5">
                <span className="text-[10px] text-emerald-400 font-bold uppercase block">कुल रकम (₹)</span>
                <input
                  type="number"
                  value={editedAmount}
                  onChange={(e) => setEditedAmount(Number(e.target.value))}
                  className="w-full bg-emerald-900 text-white font-bold p-2.5 rounded-xl border border-emerald-700 text-xs sm:text-sm focus:outline-none font-mono"
                />
              </div>

              {/* Quantity Field */}
              <div className="bg-emerald-900/30 border border-emerald-800 rounded-2xl p-4 space-y-1.5">
                <span className="text-[10px] text-emerald-400 font-bold uppercase block">मात्रा / विवरण (Quantity)</span>
                <input
                  type="text"
                  value={editedQuantity}
                  onChange={(e) => setEditedQuantity(e.target.value)}
                  className="w-full bg-emerald-900 text-white font-bold p-2.5 rounded-xl border border-emerald-700 text-xs sm:text-sm focus:outline-none"
                  placeholder="जैसे: 10 kg, 5 packet, आदि"
                />
              </div>
            </div>

            {/* Confirm Actions */}
            <div className="flex gap-2.5 justify-end border-t border-emerald-800 pt-5">
              <button
                type="button"
                onClick={() => setParsedSuggestion(null)}
                className="px-4.5 py-2.5 border border-emerald-700 text-emerald-300 font-bold rounded-xl text-xs sm:text-sm hover:bg-emerald-900 cursor-pointer"
              >
                रद्द करें (Cancel)
              </button>
              <button
                type="button"
                onClick={handleSaveTransaction}
                disabled={saveLoading}
                className="px-5 py-2.5 bg-gradient-to-r from-amber-500 to-amber-600 hover:opacity-90 disabled:opacity-50 text-emerald-950 font-extrabold rounded-xl text-xs sm:text-sm flex items-center gap-1.5 cursor-pointer shadow"
              >
                {saveLoading ? "सहेजा जा रहा है..." : "खाते में दर्ज करें"}
                {!saveLoading && <Check className="w-4 h-4 font-bold" />}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* WhatsApp Receipt Simulation Panel */}
      <AnimatePresence>
        {savedReceipt && (
          <motion.div
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="bg-[#DCF8C6] text-slate-800 rounded-3xl p-5 border border-[#128C7E]/30 shadow-md space-y-4"
          >
            <div className="flex items-center gap-2 border-b border-emerald-900/10 pb-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 inline-block" />
              <h4 className="font-bold text-emerald-950 text-xs sm:text-sm">
                ✅ सौदा दर्ज हुआ! (WhatsApp Receipt)
              </h4>
            </div>

            <div className="bg-[#ECE5DD] border border-[#d4cfc7] rounded-2xl p-4 font-mono text-xs sm:text-sm whitespace-pre-wrap leading-relaxed shadow-inner">
              {savedReceipt}
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 justify-end flex-wrap">
              <button
                onClick={() => window.print()}
                className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-white font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer border border-slate-700 transition-all"
              >
                🖨️ प्रिंट करें (Print)
              </button>
              <button
                onClick={handleCopyReceipt}
                className="px-4 py-2.5 bg-white hover:bg-slate-150 text-slate-800 font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer border border-slate-300 transition-all"
              >
                {copied ? (
                  <>
                    <Check className="w-4 h-4 text-emerald-600" />
                    कॉपी हो गया!
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" />
                    रसीद कॉपी करें
                  </>
                )}
              </button>
              <button
                onClick={handleShareReceipt}
                className="px-5 py-2.5 bg-gradient-to-r from-[#25D366] to-[#128C7E] text-white font-black rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Share2 className="w-4 h-4" />
                WhatsApp पर भेजें
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  );
}
