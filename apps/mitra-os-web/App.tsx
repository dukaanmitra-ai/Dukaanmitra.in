
import React, { useState, useEffect } from 'react';
import { Routes, Route, Navigate, useLocation, useParams } from 'react-router-dom';
import { auth, db } from './firebase';
import { onAuthStateChanged, User } from 'firebase/auth';
import { doc, getDoc, setDoc, collection, addDoc, serverTimestamp } from 'firebase/firestore';
import LandingPage from './components/LandingPage';
import Layout from './components/Layout';
import { NotFound } from './components/NotFound';
import FeaturePage from './components/FeaturePage';
import StaticPage from './components/StaticPage';
import { UserRole } from './types';
import ScrollToTop from './components/ScrollToTop';
import { Helmet } from 'react-helmet-async';
import { AuthModal } from './components/ui/AuthModal';
import { PrivacyPolicy } from './components/PrivacyPolicy';
import { TermsOfService } from './components/TermsOfService';
import { StoreDashboard } from './components/StoreDashboard';
import { AdminDashboard } from './components/AdminDashboard';
import { WhatsAppSimulation } from './components/WhatsAppSimulation';
import About from './components/About';
import Features from './components/Features';
import Pricing from './components/Pricing';
import FAQ from './components/FAQ';
import Blog from './components/Blog';
import BlogPost from './components/BlogPost';
import CityPage from './components/CityPage';
import SeoDashboard from './components/SeoDashboard';
import Contact from './components/Contact';
import Services from './components/Services';
import HowItWorks from './components/HowItWorks';
import CaseStudies from './components/CaseStudies';
import FreeTools from './components/FreeTools';
import Templates from './components/Templates';
import { WhatsAppShopManagement } from './components/WhatsAppShopManagement';
import { GoogleReviewsShop } from './components/GoogleReviewsShop';
import { UdhaarManagementApp } from './components/UdhaarManagementApp';
import { ComparisonPage } from './components/ComparisonPage';
import { ProgrammaticSeoPage } from './components/ProgrammaticSeoPage';
import { RetailAiWiki } from './components/RetailAiWiki';
import { Coverage } from './components/Coverage';
import { GlobalCityPage } from './components/GlobalCityPage';
import { StateHubPage } from './components/StateHubPage';
import { OfficialDomainWarning } from './components/OfficialDomainWarning';
import AndroidBuildApp from './components/AndroidBuildApp';
import { KeywordsDirectory } from './components/KeywordsDirectory';
import { DukaanMitraEngineeringBible } from './components/DukaanMitraEngineeringBible';
import { AiEngineeringEcosystem } from './components/AiEngineeringEcosystem';
import { LoginPage } from './components/LoginPage';

function CityRedirect() {
  const { city } = useParams<{ city: string }>();
  const validCities = [
    "lucknow", "kanpur", "delhi", "mumbai", "bangalore", "pune", "ahmedabad", "hyderabad", "chennai", "kolkata", "jaipur", "surat",
    "agra", "aligarh", "allahabad", "amritsar", "aurangabad", "bareilly", "bhavnagar", "bhiwandi", "bhopal", "bhubaneswar",
    "bikaner", "chandigarh", "coimbatore", "cuttack", "dehradun", "dhanbad", "bhilai", "durgapur", "erode", "faridabad",
    "firozabad", "ghaziabad", "gorakhpur", "gulbarga", "guntur", "gwalior", "guwahati", "hubli", "indore", "jabalpur",
    "jalandhar", "jalgaon", "jamnagar", "jamshedpur", "jhansi", "jodhpur", "kakinada", "kochi", "kolhapur", "kollam",
    "kota", "kozhikode", "kurnool", "ludhiana", "madurai", "malegaon", "mangalore", "meerut", "moradabad", "mysore",
    "nagpur", "nanded", "nashik", "nellore", "noida", "patna", "pondicherry", "raipur", "rajkot", "rajahmundry", "ranchi",
    "rourkela", "salem", "sangli", "siliguri", "solapur", "srinagar", "thiruvananthapuram", "thrissur", "tiruchirappalli",
    "tirunelveli", "tiruppur", "ujjain", "vadodara", "varanasi", "vasai-virar", "vijayawada", "visakhapatnam", "warangal",
    "gurgaon", "ajmer", "akola", "ulhasnagar", "saharanpur", "rohtak", "mathura", "gaya"
  ];
  if (city && validCities.includes(city.toLowerCase())) {
    return <Navigate to={`/solutions/retail-ai-${city.toLowerCase()}`} replace />;
  }
  return <NotFound />;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<UserRole | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const location = useLocation();

  // Dynamic initialization of Google Analytics (GA4)
  useEffect(() => {
    const measurementId = import.meta.env.VITE_GA_MEASUREMENT_ID;
    if (measurementId && typeof window !== 'undefined') {
      // Check if gtag script is already added to prevent duplicate additions
      if (!document.querySelector(`script[src*="gtag/js?id=${measurementId}"]`)) {
        const script1 = document.createElement('script');
        script1.async = true;
        script1.src = `https://www.googletagmanager.com/gtag/js?id=${measurementId}`;
        document.head.appendChild(script1);

        const script2 = document.createElement('script');
        script2.innerHTML = `
          window.dataLayer = window.dataLayer || [];
          function gtag(){window.dataLayer.push(arguments);}
          window.gtag = gtag;
          gtag('js', new Date());
          gtag('config', '${measurementId}', { send_page_view: false });
        `;
        document.head.appendChild(script2);
      }
    }
  }, []);

  // Track page views on route changes
  useEffect(() => {
    const measurementId = import.meta.env.VITE_GA_MEASUREMENT_ID;
    if (measurementId && typeof window !== 'undefined') {
      const gtag = window.gtag || function(...args: any[]) { 
        (window.dataLayer = window.dataLayer || []).push(args); 
      };
      gtag('config', measurementId, {
        page_path: location.pathname + location.search,
        page_location: window.location.href,
        page_title: document.title,
      });
    }
  }, [location]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      if (u) {
        try {
          // Check role
          const adminDoc = await getDoc(doc(db, 'admins', u.uid));
          if (adminDoc.exists()) {
            setRole({ uid: u.uid, role: 'superadmin' });
          } else {
            // Check if merchant has a store
            const merchantDoc = await getDoc(doc(db, 'merchants', u.uid));
            if (merchantDoc.exists()) {
              const storeId = merchantDoc.data().storeId;
              setRole({ uid: u.uid, role: 'merchant', storeId });
            } else {
              // New user, create a default store for demo
              const storeRef = await addDoc(collection(db, 'stores'), {
                name: `${u.displayName}'s Retail Store`,
                ownerUid: u.uid,
                whatsappNumber: "+91 98765 43210",
                createdAt: serverTimestamp(),
                totalSales: 45200,
                totalUdhaar: 12500
              });
              await setDoc(doc(db, 'merchants', u.uid), { storeId: storeRef.id });
              setRole({ uid: u.uid, role: 'merchant', storeId: storeRef.id });
              
              // Seed transactions
              const txs = [
                { type: 'sale', amount: 500, items: '2kg Sugar, Milk', date: 'Just now', timestamp: Date.now() },
                { type: 'udhaar', amount: 1500, items: 'Flour 10kg, Cooking Oil', date: '2 hours ago', timestamp: Date.now() - 7200000 },
                { type: 'payment', amount: 800, items: 'Paid old udhaar', date: 'Yesterday', timestamp: Date.now() - 86400000 }
              ];
              for (const tx of txs) {
                await addDoc(collection(db, 'stores', storeRef.id, 'transactions'), tx);
              }
              
              // Seed customers
              const custs = [
                { phone: '9876543210', name: 'Ramesh Singh', totalLTV: 4500, balance: 2500, lastSeen: 'Today' },
                { phone: '9876543211', name: 'Suresh Kumar', totalLTV: 1500, balance: 1500, lastSeen: 'Yesterday' },
                { phone: '9876543212', name: 'Manoj Tiwari', totalLTV: 3200, balance: 1200, lastSeen: '2 days ago' },
                { phone: '9876543213', name: 'Anita Devi', totalLTV: 5400, balance: 800, lastSeen: 'Today' }
              ];
              for (const cust of custs) {
                await addDoc(collection(db, 'stores', storeRef.id, 'customers'), cust);
              }
            }
          }
        } catch (error) {
          console.error("Auth init error:", error);
        }
      } else {
        setRole(null);
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const handleLogin = () => {
    setIsAuthModalOpen(true);
  };

  const getDemoAuth = (): { authenticated?: boolean; role?: string; storeId?: string } | null => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = localStorage.getItem("dm_demo_auth");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };

  const activeDemoAuth = getDemoAuth();
  const resolvedStoreId = role?.storeId || activeDemoAuth?.storeId || "sharma-kirana-demo";

  const ProtectedRoute = ({ children, adminOnly = false }: { children: React.ReactNode, adminOnly?: boolean }) => {
    if (loading) return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-white">
        <div className="relative group">
          <div className="w-20 h-20 bg-indigo-600 rounded-[1.5rem] flex items-center justify-center shadow-[8px_8px_0px_0px_rgba(15,23,42,1)] animate-bounce">
            <span className="text-white text-4xl font-black italic">D</span>
          </div>
          <div className="absolute -bottom-16 left-1/2 -translate-x-1/2 whitespace-nowrap">
             <p className="text-slate-900 font-black uppercase tracking-[0.3em] text-[10px] italic animate-pulse">Initialising Munim AI v2.0...</p>
          </div>
        </div>
      </div>
    );

    // Support both Firebase authenticated session and Instant Demo session
    const demoAuth = getDemoAuth();
    const isAuthed = !!user || !!(demoAuth && demoAuth.authenticated);
    const activeRole = role?.role || demoAuth?.role;

    if (!isAuthed) {
      return <Navigate to="/login" replace />;
    }
    if (adminOnly && activeRole !== 'superadmin') {
      return <Navigate to="/dashboard" replace />;
    }
    return <>{children}</>;
  };

  return (
    <>
      <Helmet>
        <link rel="canonical" href={`https://dukaanmitra.in${location.pathname}`} />
        <meta property="og:url" content={`https://dukaanmitra.in${location.pathname}`} />
        <meta property="og:image" content="https://dukaanmitra.in/logo.svg" />
        <meta name="twitter:image" content="https://dukaanmitra.in/logo.svg" />
      </Helmet>
      <Layout isAdmin={role?.role === 'superadmin'} user={user} onLogin={handleLogin}>
      <ScrollToTop />
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/about" element={<About />} />
          <Route path="/features" element={<Features />} />
          <Route path="/whatsapp-ai" element={<FeaturePage />} />
          <Route path="/inventory" element={<FeaturePage />} />
          <Route path="/billing" element={<FeaturePage />} />
          <Route path="/udhaar" element={<FeaturePage />} />
          <Route path="/analytics" element={<FeaturePage />} />
          <Route path="/crm" element={<FeaturePage />} />
          <Route path="/retail-ai" element={<FeaturePage />} />

          <Route path="/pricing" element={<Pricing />} />
          <Route path="/contact" element={<Contact />} />
          <Route path="/docs" element={<StaticPage />} />
          <Route path="/changelog" element={<StaticPage />} />
          <Route path="/roadmap" element={<StaticPage />} />
          <Route path="/founder" element={<StaticPage />} />
          <Route path="/security" element={<StaticPage />} />
          <Route path="/support" element={<StaticPage />} />
          <Route path="/bible" element={
            <ProtectedRoute adminOnly>
              <DukaanMitraEngineeringBible user={user} role={role?.role} onLogin={handleLogin} />
            </ProtectedRoute>
          } />
          <Route path="/engineering-bible" element={
            <ProtectedRoute adminOnly>
              <DukaanMitraEngineeringBible user={user} role={role?.role} onLogin={handleLogin} />
            </ProtectedRoute>
          } />

          <Route path="/services" element={<Services />} />
          <Route path="/how-it-works" element={<HowItWorks />} />
          <Route path="/case-studies" element={<CaseStudies />} />
          <Route path="/free-tools" element={<FreeTools />} />
          <Route path="/android-app" element={<AndroidBuildApp />} />
          <Route path="/official-domain" element={<OfficialDomainWarning />} />
          <Route path="/ai-ecosystem" element={<AiEngineeringEcosystem />} />
          <Route path="/ecosystem" element={<AiEngineeringEcosystem />} />
          <Route path="/login" element={<LoginPage onLoginSuccess={(r, s) => setRole({ uid: 'usr_demo', role: r, storeId: s })} />} />
          <Route path="/auth" element={<LoginPage onLoginSuccess={(r, s) => setRole({ uid: 'usr_demo', role: r, storeId: s })} />} />
          <Route path="/templates" element={<Templates />} />
          <Route path="/faq" element={<FAQ />} />
          <Route path="/blog" element={<Blog />} />
          <Route path="/blog/:slug" element={<BlogPost />} />
          <Route path="/knowledge" element={<RetailAiWiki />} />
          <Route path="/coverage" element={<Coverage />} />
          <Route path="/seo-dashboard" element={
            <ProtectedRoute adminOnly>
              <SeoDashboard />
            </ProtectedRoute>
          } />
          <Route path="/privacy" element={<PrivacyPolicy onBack={() => {}} />} />
          <Route path="/terms" element={<TermsOfService onBack={() => {}} />} />
          <Route path="/whatsapp-shop-management" element={<WhatsAppShopManagement />} />
          <Route path="/get-more-google-reviews-for-shop" element={<GoogleReviewsShop />} />
          <Route path="/udhaar-management-app" element={<UdhaarManagementApp />} />
          <Route path="/compare/:competitor" element={<ComparisonPage />} />
          <Route path="/p/:slug" element={<ProgrammaticSeoPage />} />
          <Route path="/keywords" element={<KeywordsDirectory />} />
          <Route path="/solutions/:country/:state" element={<StateHubPage />} />
          <Route path="/solutions/:country/:state/:city" element={<GlobalCityPage />} />
          <Route path="/solutions/retail-ai-:city" element={<CityPage />} />
          <Route path="/:city" element={<CityRedirect />} />

          {/* Merchant Routes */}
          <Route path="/demo" element={<StoreDashboard storeId="demo-mode" />} />
          <Route path="/dashboard" element={
            <ProtectedRoute>
              <StoreDashboard storeId={resolvedStoreId} />
            </ProtectedRoute>
          } />
          <Route path="/whatsapp" element={
            <ProtectedRoute>
              <div className="flex flex-col items-center justify-center min-h-[calc(100vh-2rem)] px-6 py-8 lg:px-12 bg-[#F4F6FA]">
                <div className="w-full max-w-2xl">
                  <header className="text-center mb-6">
                    <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                      WhatsApp Munim AI
                    </h1>
                    <p className="mt-1.5 text-sm text-slate-600">
                      Log a sale, udhaar, or payment and confirm it straight to your dashboard.
                    </p>
                  </header>
                  <section
                    aria-label="WhatsApp Munim AI Chat"
                    className="w-full h-[620px] rounded-2xl border-2 border-slate-800 bg-white shadow-xl overflow-hidden"
                  >
                    <WhatsAppSimulation storeId={resolvedStoreId} />
                  </section>
                </div>
              </div>
            </ProtectedRoute>
          } />

          {/* Admin Routes */}
          <Route path="/admin" element={
            <ProtectedRoute adminOnly>
              <AdminDashboard />
            </ProtectedRoute>
          } />

          {/* Fallback */}
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Layout>
    <AuthModal isOpen={isAuthModalOpen} onClose={() => setIsAuthModalOpen(false)} />
    </>
  );
}
