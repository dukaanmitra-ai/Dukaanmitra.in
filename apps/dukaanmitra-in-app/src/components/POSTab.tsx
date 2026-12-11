import React, { useState, useRef, useEffect, useMemo } from "react";
import { Search, ShoppingCart, CreditCard, Camera, ScanLine, UserPlus, Minus, Plus, Trash2, Receipt, ArrowLeft, Printer, MessageCircle, ArrowRight, User, PackagePlus, X } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { Product, Customer } from "../types";
import { formatRupees, addTransaction, addCustomer, scanBillPhoto, addProduct, fetchWithAuth } from "../utils";

export default function POSTab({ products, customers, onRefreshDB }: any) {
  const [cart, setCart] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<string>("");
  const [paymentType, setPaymentType] = useState<'cash_sale' | 'credit'>('cash_sale');
  
  const [showAddCustomer, setShowAddCustomer] = useState(false);
  const [newCustName, setNewCustName] = useState("");
  const [newCustPhone, setNewCustPhone] = useState("");
  const [isAddingCustomer, setIsAddingCustomer] = useState(false);

  const [showAddProduct, setShowAddProduct] = useState(false);
  const [newProdName, setNewProdName] = useState("");
  const [newProdPrice, setNewProdPrice] = useState("");
  const [newProdStock, setNewProdStock] = useState("");
  const [isAddingProduct, setIsAddingProduct] = useState(false);

  const [showReceipt, setShowReceipt] = useState(false);
  const [receiptData, setReceiptData] = useState<any>(null);
  const [sendingReceipt, setSendingReceipt] = useState(false);
  const [isCheckout, setIsCheckout] = useState(false);

  const filteredProducts = useMemo(() => {
    return products.filter((p: any) => p.name.toLowerCase().includes(search.toLowerCase()));
  }, [products, search]);

  const addToCart = (product: Product) => {
    const existing = cart.find(c => c.id === product.id);
    if (existing) {
      setCart(cart.map(c => c.id === product.id ? { ...c, qty: c.qty + 1 } : c));
    } else {
      setCart([...cart, { ...product, qty: 1 }]);
    }
  };

  const updateQty = (id: string, delta: number) => {
    setCart(cart.map(c => {
      if (c.id === id) {
        const newQty = Math.max(1, c.qty + delta);
        return { ...c, qty: newQty };
      }
      return c;
    }));
  };

  const removeFromCart = (id: string) => {
    setCart(cart.filter(c => c.id !== id));
  };

  const total = cart.reduce((sum, item) => sum + (item.price * item.qty), 0);

  const handleCheckout = async () => {
    if (cart.length === 0) return;
    if (paymentType === 'credit' && !selectedCustomer) {
      alert("उधार के लिए ग्राहक चुनना आवश्यक है।");
      return;
    }
    
    setIsCheckout(true);
    try {
      const summaryNotes = cart.map(c => `${c.name} x${c.qty}`).join(", ");
      const customer = customers.find((c: any) => c.id === selectedCustomer);
      const custId = selectedCustomer || "cash_customer"; // fallback
      
      await addTransaction(
        custId, 
        total, 
        paymentType, 
        "POS Sale", 
        summaryNotes, 
        `POS Sale - ${cart.length} items`
      );

      setReceiptData({
        billNo: new Date().getTime().toString().slice(-6),
        date: new Date().toLocaleDateString('hi-IN'),
        customerName: customer ? customer.name : "नकद ग्राहक (Cash)",
        customerPhone: customer ? customer.phone : "",
        items: cart.map(c => ({ name: c.name, quantity: c.qty, price: c.price, total: c.qty * c.price })),
        amount: total
      });

      setCart([]);
      setSelectedCustomer("");
      if (onRefreshDB) onRefreshDB();
      setShowReceipt(true);
    } catch (err: any) {
      alert("Checkout failed: " + err.message);
    } finally {
      setIsCheckout(false);
    }
  };

  const handleAddCustomer = async (e: any) => {
    e.preventDefault();
    if (!newCustName) return;
    setIsAddingCustomer(true);
    try {
      const cust = await addCustomer(newCustName, newCustPhone, 0, true);
      if (onRefreshDB) onRefreshDB();
      setSelectedCustomer(cust.id);
      setShowAddCustomer(false);
      setNewCustName("");
      setNewCustPhone("");
    } catch (err) {
      alert("ग्राहक जोड़ने में विफल।");
    } finally {
      setIsAddingCustomer(false);
    }
  };

  const handleAddProduct = async (e: any) => {
    e.preventDefault();
    if (!newProdName || !newProdPrice) return;
    setIsAddingProduct(true);
    try {
      const pPrice = Number(newProdPrice);
      const pStock = Number(newProdStock) || 0;
      await addProduct(newProdName, pStock, "piece", pPrice, pPrice * 0.8, 5);
      if (onRefreshDB) onRefreshDB();
      setShowAddProduct(false);
      setNewProdName("");
      setNewProdPrice("");
      setNewProdStock("");
    } catch (err) {
      alert("उत्पाद जोड़ने में विफल।");
    } finally {
      setIsAddingProduct(false);
    }
  };

  return (
    <div className="h-full flex flex-col md:flex-row gap-4 p-4 overflow-hidden bg-slate-50 relative">
      {/* Products Selection */}
      <div className="flex-1 flex flex-col bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col gap-3">
          <div className="flex items-center justify-between">
             <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
               <ScanLine className="w-5 h-5 text-indigo-600" />
               सौदा दर्ज करें (POS)
             </h2>
             <button onClick={() => setShowAddProduct(true)} className="p-2 bg-emerald-50 text-emerald-600 rounded-xl hover:bg-emerald-100 transition-colors flex items-center gap-2 text-sm font-bold">
                <PackagePlus className="w-4 h-4" /> नया उत्पाद
             </button>
          </div>
          <div className="relative">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 w-5 h-5" />
            <input 
              type="text" 
              placeholder="उत्पाद खोजें (Search products)..." 
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="w-full pl-12 pr-4 py-3 bg-slate-50 rounded-2xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm font-medium"
            />
          </div>
        </div>
        
        <div className="flex-1 overflow-y-auto p-4 grid grid-cols-2 lg:grid-cols-3 gap-3">
          {filteredProducts.length === 0 ? (
             <div className="col-span-full py-8 text-center text-slate-500">कोई उत्पाद नहीं मिला।</div>
          ) : (
            filteredProducts.map((p: any) => (
              <motion.div 
                whileTap={{ scale: 0.95 }}
                key={p.id} 
                onClick={() => addToCart(p)} 
                className="bg-white border border-slate-200 p-3 rounded-2xl shadow-sm hover:shadow-md transition-all cursor-pointer flex flex-col justify-between"
              >
                <div className="flex justify-between items-start mb-2">
                  <span className="font-bold text-slate-800 text-sm leading-tight">{p.name}</span>
                </div>
                <div className="flex justify-between items-end mt-2">
                  <span className="text-[10px] font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md">स्टॉक: {p.stock}</span>
                  <span className="font-black text-indigo-600">{formatRupees(p.price)}</span>
                </div>
              </motion.div>
            ))
          )}
        </div>
      </div>

      {/* Cart & Payment Panel */}
      <div className="w-full md:w-[380px] bg-white rounded-3xl shadow-sm border border-slate-100 flex flex-col overflow-hidden">
        {/* Customer Selection */}
        <div className="p-4 border-b border-slate-100 bg-slate-50">
           <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-bold text-slate-600 flex items-center gap-1">
                 <User className="w-3.5 h-3.5" /> ग्राहक (Customer)
              </label>
              <button 
                 onClick={() => setShowAddCustomer(true)}
                 className="text-indigo-600 text-[11px] font-bold flex items-center gap-1 hover:underline"
              >
                 <UserPlus className="w-3 h-3" /> नया ग्राहक
              </button>
           </div>
           <select 
              value={selectedCustomer}
              onChange={(e) => setSelectedCustomer(e.target.value)}
              className="w-full bg-white border border-slate-200 p-2.5 rounded-xl text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500"
           >
              <option value="">-- नकद बिक्री (Cash Sale) --</option>
              {customers.map((c: any) => (
                 <option key={c.id} value={c.id}>{c.name} {c.phone ? `(${c.phone})` : ""}</option>
              ))}
           </select>
        </div>

        {/* Cart Items */}
        <div className="flex-1 overflow-y-auto p-4 bg-slate-50/30">
          {cart.length === 0 ? (
             <div className="h-full flex flex-col items-center justify-center text-slate-400 opacity-60 gap-3">
                <div className="w-16 h-16 bg-slate-100 rounded-full flex items-center justify-center">
                  <ShoppingCart className="w-8 h-8" />
                </div>
                <p className="text-sm font-medium">कोई उत्पाद नहीं (Empty Cart)</p>
             </div>
          ) : (
            <div className="space-y-3">
              <AnimatePresence>
                {cart.map((item) => (
                  <motion.div 
                    initial={{ opacity: 0, x: 20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    key={item.id} 
                    className="flex flex-col p-3 bg-white border border-slate-100 rounded-2xl shadow-sm"
                  >
                    <div className="flex justify-between items-start mb-2">
                      <span className="font-bold text-slate-800 text-sm">{item.name}</span>
                      <button onClick={() => removeFromCart(item.id)} className="text-rose-400 hover:text-rose-600 p-1">
                         <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3 bg-slate-50 rounded-lg p-1 border border-slate-100">
                         <button onClick={() => updateQty(item.id, -1)} className="p-1 text-slate-600 hover:bg-slate-200 rounded-md">
                           <Minus className="w-4 h-4" />
                         </button>
                         <span className="w-6 text-center font-bold text-sm">{item.qty}</span>
                         <button onClick={() => updateQty(item.id, 1)} className="p-1 text-slate-600 hover:bg-slate-200 rounded-md">
                           <Plus className="w-4 h-4" />
                         </button>
                      </div>
                      <span className="font-black text-slate-900">{formatRupees(item.price * item.qty)}</span>
                    </div>
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>
          )}
        </div>

        {/* Checkout Summary */}
        <div className="p-4 bg-white border-t border-slate-100">
           <div className="flex justify-between items-center mb-4">
              <span className="text-slate-500 font-bold text-sm">कुल रकम (Total)</span>
              <span className="text-3xl font-black text-indigo-600">{formatRupees(total)}</span>
           </div>

           <div className="grid grid-cols-2 gap-2 mb-4">
              <button 
                onClick={() => setPaymentType('cash_sale')}
                className={`py-2 rounded-xl text-sm font-bold border-2 transition-all ${paymentType === 'cash_sale' ? 'border-indigo-600 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-500 hover:bg-slate-50'}`}
              >
                नकद (Cash)
              </button>
              <button 
                onClick={() => setPaymentType('credit')}
                className={`py-2 rounded-xl text-sm font-bold border-2 transition-all flex justify-center items-center gap-1 ${paymentType === 'credit' ? 'border-rose-500 bg-rose-50 text-rose-700' : 'border-slate-200 text-slate-500 hover:bg-slate-50'}`}
              >
                उधार (Credit)
              </button>
           </div>

           <button 
              disabled={cart.length === 0 || isCheckout}
              onClick={handleCheckout}
              className="w-full py-4 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold rounded-2xl text-base shadow-xl shadow-indigo-600/20 active:scale-95 transition-all flex justify-center items-center gap-2"
           >
              {isCheckout ? "Processing..." : (
                <>
                  पक्के करें (Checkout) <ArrowRight className="w-5 h-5" />
                </>
              )}
           </button>
        </div>
      </div>

      {/* Add Customer Modal */}
      <AnimatePresence>
        {showAddCustomer && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl p-6 w-full max-w-sm shadow-2xl"
            >
              <div className="flex justify-between items-center mb-5">
                 <h3 className="text-lg font-bold text-slate-800">नया ग्राहक जोड़ें</h3>
                 <button onClick={() => setShowAddCustomer(false)} className="p-2 bg-slate-100 text-slate-500 rounded-full hover:bg-slate-200">
                    <X className="w-4 h-4" />
                 </button>
              </div>
              <form onSubmit={handleAddCustomer} className="space-y-4">
                 <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">नाम (Name) *</label>
                    <input 
                      type="text" required
                      value={newCustName} onChange={e => setNewCustName(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 p-3 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                      placeholder="e.g. राहुल"
                    />
                 </div>
                 <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">फ़ोन (Phone)</label>
                    <input 
                      type="tel"
                      value={newCustPhone} onChange={e => setNewCustPhone(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 p-3 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                      placeholder="99XXXXXXXX"
                    />
                 </div>
                 <button 
                   type="submit" disabled={isAddingCustomer}
                   className="w-full py-3 bg-indigo-600 text-white font-bold rounded-xl hover:bg-indigo-700 shadow-md transition-all mt-2"
                 >
                   {isAddingCustomer ? "जोड़ा जा रहा है..." : "सुरक्षित करें (Save)"}
                 </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Add Product Modal */}
      <AnimatePresence>
        {showAddProduct && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl p-6 w-full max-w-sm shadow-2xl"
            >
              <div className="flex justify-between items-center mb-5">
                 <h3 className="text-lg font-bold text-slate-800">नया उत्पाद जोड़ें</h3>
                 <button onClick={() => setShowAddProduct(false)} className="p-2 bg-slate-100 text-slate-500 rounded-full hover:bg-slate-200">
                    <X className="w-4 h-4" />
                 </button>
              </div>
              <form onSubmit={handleAddProduct} className="space-y-4">
                 <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">नाम (Name) *</label>
                    <input 
                      type="text" required
                      value={newProdName} onChange={e => setNewProdName(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 p-3 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                      placeholder="e.g. चीनी 1kg"
                    />
                 </div>
                 <div className="grid grid-cols-2 gap-3">
                   <div>
                      <label className="block text-xs font-bold text-slate-600 mb-1">कीमत (₹) *</label>
                      <input 
                        type="number" required
                        value={newProdPrice} onChange={e => setNewProdPrice(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 p-3 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                        placeholder="e.g. 50"
                      />
                   </div>
                   <div>
                      <label className="block text-xs font-bold text-slate-600 mb-1">स्टॉक</label>
                      <input 
                        type="number"
                        value={newProdStock} onChange={e => setNewProdStock(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 p-3 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                        placeholder="e.g. 10"
                      />
                   </div>
                 </div>
                 <button 
                   type="submit" disabled={isAddingProduct}
                   className="w-full py-3 bg-indigo-600 text-white font-bold rounded-xl hover:bg-indigo-700 shadow-md transition-all mt-2"
                 >
                   {isAddingProduct ? "जोड़ा जा रहा है..." : "उत्पाद सुरक्षित करें"}
                 </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Receipt Modal */}
      <AnimatePresence>
        {showReceipt && receiptData && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }} 
              animate={{ scale: 1, opacity: 1 }} 
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-[#123824] rounded-2xl w-full max-w-sm overflow-hidden flex flex-col shadow-2xl border border-white/10"
            >
              <div className="px-5 py-4 flex items-center justify-between border-b border-white/10">
                <button onClick={() => setShowReceipt(false)} className="p-1.5 bg-white/10 text-white rounded-full hover:bg-white/20 transition-colors">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h3 className="text-white font-bold text-sm">सौदा दर्ज हुआ ✅</h3>
                <div className="w-8"></div>
              </div>
              
              <div className="flex-1 p-5 overflow-y-auto">
                <div className="bg-[#FBF7EF] text-[#2A2A22] rounded-md font-mono text-[11px] leading-relaxed p-4 relative shadow-inner" style={{ borderTop: '8px dotted transparent', borderBottom: '8px dotted transparent' }}>
                  <div className="text-center font-bold mb-1 text-sm">श्री गणेश किराना स्टोर</div>
                  <div className="text-center mb-3 text-[10px] uppercase tracking-widest text-gray-500">सौदा रसीद (Receipt)</div>
                  <div className="border-t border-dashed border-gray-400 my-2"></div>
                  <div className="flex justify-between"><span>दिनांक:</span><span>{receiptData.date}</span></div>
                  <div className="flex justify-between"><span>रसीद क्र:</span><span>{receiptData.billNo}</span></div>
                  <div className="flex justify-between"><span>ग्राहक:</span><span className="font-bold">{receiptData.customerName}</span></div>
                  <div className="border-t border-dashed border-gray-400 my-2"></div>
                  <div className="mb-2 font-bold flex justify-between text-xs">
                    <span>विवरण</span>
                    <span>रकम</span>
                  </div>
                  {receiptData.items.map((item: any, i: number) => (
                    <div key={i} className="flex justify-between items-start mb-1">
                      <div className="pr-2">
                        <div className="font-bold">{item.name}</div>
                        <div className="text-[9px] text-gray-500">{item.quantity} x ₹{item.price}</div>
                      </div>
                      <div className="font-bold whitespace-nowrap">₹{item.total}</div>
                    </div>
                  ))}
                  <div className="border-t border-dashed border-gray-400 my-2"></div>
                  <div className="font-black flex justify-between mt-1 text-sm bg-gray-200/50 p-1 rounded">
                    <span>कुल रकम:</span>
                    <span>₹{receiptData.amount}</span>
                  </div>
                  <div className="text-center mt-4 text-[10px] text-gray-500 font-bold">धन्यवाद! आपका दिन शुभ हो। 🙏</div>
                </div>
              </div>
              
              <div className="p-4 space-y-3 bg-[#0B2818] border-t border-white/5">
                <button 
                  className="w-full py-3 bg-white/10 hover:bg-white/20 text-white font-bold rounded-xl text-sm flex items-center justify-center gap-2 transition-colors"
                  onClick={() => window.print()}
                >
                  <Printer className="w-4 h-4" /> प्रिंट करें (Print)
                </button>
                <button 
                  className="w-full py-3 bg-[#16A34A] hover:bg-[#12883e] text-white font-bold rounded-xl text-sm flex items-center justify-center gap-2 transition-colors shadow-lg disabled:opacity-50"
                  disabled={sendingReceipt}
                  onClick={async () => {
                    if (!receiptData.customerPhone) {
                       alert("ग्राहक का मोबाइल नंबर दर्ज नहीं है। कृपया ग्राहक प्रोफ़ाइल अपडेट करें।");
                       return;
                    }
                    setSendingReceipt(true);
                    try {
                      const res = await fetchWithAuth("/api/whatsapp/send-bill", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          customerName: receiptData.customerName,
                          phone: receiptData.customerPhone,
                          amount: receiptData.amount,
                          billNo: receiptData.billNo,
                          items: receiptData.items
                        })
                      });
                      const data = await res.json();
                      if (data.success) {
                        alert("✅ WhatsApp पर रसीद भेज दी गई!");
                      } else {
                        alert("❌ एरर: " + (data.error || "Failed to send"));
                      }
                    } catch (e: any) {
                       alert("❌ नेटवर्क एरर: " + e.message);
                    } finally {
                       setSendingReceipt(false);
                    }
                  }}
                >
                  {sendingReceipt ? "भेज रहे हैं..." : <><MessageCircle className="w-4 h-4" /> WhatsApp पर भेजें</>}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
