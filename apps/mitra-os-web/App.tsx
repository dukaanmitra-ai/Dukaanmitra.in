
import React, { useEffect, lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import LandingPage from './components/LandingPage';
import Layout from './components/Layout';
import { NotFound } from './components/NotFound';
import ScrollToTop from './components/ScrollToTop';
import { Helmet } from 'react-helmet-async';
import { ToastProvider } from './components/ui/ToastProvider';
import { AuthSessionProvider, useAuthSession } from './contexts/AuthSessionContext';
import { DEMO_STORE_ID, readDemoSession } from './lib/demoSessionStorage';
import { LoginPage } from './components/LoginPage';

function lazyNamed<
  T extends Record<string, React.ComponentType<any>>,
  K extends keyof T
>(factory: () => Promise<T>, exportName: K) {
  return lazy(() => factory().then((module) => ({ default: module[exportName] })));
}

const FeaturePage = lazy(() => import('./components/FeaturePage'));
const StaticPage = lazy(() => import('./components/StaticPage'));
const PrivacyPolicy = lazyNamed(() => import('./components/PrivacyPolicy'), 'PrivacyPolicy');
const TermsOfService = lazyNamed(() => import('./components/TermsOfService'), 'TermsOfService');
const AdminDashboard = lazyNamed(() => import('./components/AdminDashboard'), 'AdminDashboard');
const WhatsAppSimulation = lazyNamed(() => import('./components/WhatsAppSimulation'), 'WhatsAppSimulation');
const About = lazy(() => import('./components/About'));
const Features = lazy(() => import('./components/Features'));
const Pricing = lazy(() => import('./components/Pricing'));
const FAQ = lazy(() => import('./components/FAQ'));
const Blog = lazy(() => import('./components/Blog'));
const BlogPost = lazy(() => import('./components/BlogPost'));
const CityPage = lazy(() => import('./components/CityPage'));
const SeoDashboard = lazy(() => import('./components/SeoDashboard'));
const Contact = lazy(() => import('./components/Contact'));
const Services = lazy(() => import('./components/Services'));
const HowItWorks = lazy(() => import('./components/HowItWorks'));
const CaseStudies = lazy(() => import('./components/CaseStudies'));
const FreeTools = lazy(() => import('./components/FreeTools'));
const Templates = lazy(() => import('./components/Templates'));
const WhatsAppShopManagement = lazyNamed(() => import('./components/WhatsAppShopManagement'), 'WhatsAppShopManagement');
const GoogleReviewsShop = lazyNamed(() => import('./components/GoogleReviewsShop'), 'GoogleReviewsShop');
const UdhaarManagementApp = lazyNamed(() => import('./components/UdhaarManagementApp'), 'UdhaarManagementApp');
const ComparisonPage = lazyNamed(() => import('./components/ComparisonPage'), 'ComparisonPage');
const ProgrammaticSeoPage = lazyNamed(() => import('./components/ProgrammaticSeoPage'), 'ProgrammaticSeoPage');
const RetailAiWiki = lazyNamed(() => import('./components/RetailAiWiki'), 'RetailAiWiki');
const Coverage = lazyNamed(() => import('./components/Coverage'), 'Coverage');
const GlobalCityPage = lazyNamed(() => import('./components/GlobalCityPage'), 'GlobalCityPage');
const StateHubPage = lazyNamed(() => import('./components/StateHubPage'), 'StateHubPage');
const OfficialDomainWarning = lazyNamed(() => import('./components/OfficialDomainWarning'), 'OfficialDomainWarning');
const AndroidBuildApp = lazy(() => import('./components/AndroidBuildApp'));
const KeywordsDirectory = lazyNamed(() => import('./components/KeywordsDirectory'), 'KeywordsDirectory');
const DukaanMitraEngineeringBible = lazyNamed(() => import('./components/DukaanMitraEngineeringBible'), 'DukaanMitraEngineeringBible');
const AiEngineeringEcosystem = lazyNamed(() => import('./components/AiEngineeringEcosystem'), 'AiEngineeringEcosystem');

const RouteLoadingFallback = () => (
  <div className="min-h-screen flex flex-col items-center justify-center bg-white">
    <div className="relative group">
      <div className="w-20 h-20 bg-indigo-600 rounded-[1.5rem] flex items-center justify-center shadow-[8px_8px_0px_0px_rgba(15,23,42,1)] animate-bounce">
        <span className="text-white text-4xl font-black italic">D</span>
      </div>
      <div className="absolute -bottom-16 left-1/2 -translate-x-1/2 whitespace-nowrap">
        <p className="text-slate-900 font-black uppercase tracking-[0.3em] text-[10px] italic animate-pulse">
          Loading Munim AI...
        </p>
      </div>
    </div>
  </div>
);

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

const UNIFIED_NEXT_ORIGIN =
  import.meta.env.VITE_UNIFIED_NEXT_ORIGIN || 'https://dukaanmitra.in';

function UnifiedNextRedirect({ targetPath }: { targetPath: string }) {
  const normalizedTarget = `${UNIFIED_NEXT_ORIGIN}/en${targetPath.startsWith('/') ? targetPath : `/${targetPath}`}`;

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.hostname !== 'localhost') {
      window.location.replace(normalizedTarget);
    }
  }, [normalizedTarget]);

  return (
    <div
      data-testid="unified-next-redirect"
      className="min-h-screen flex flex-col items-center justify-center bg-slate-50 px-6 text-center"
    >
      <div className="max-w-md rounded-3xl bg-white p-8 shadow-sm border border-slate-200 space-y-4">
        <p className="text-xs font-bold uppercase tracking-widest text-indigo-600">
          DukaanMitra Unified Console
        </p>
        <h1 className="text-2xl font-extrabold text-slate-900">
          This route has moved to the unified Next.js app
        </h1>
        <p className="text-sm text-slate-600">
          Your store ledger and customer balances now live on the localized DukaanMitra platform.
        </p>
        <a
          href={normalizedTarget}
          className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold transition-colors"
        >
          Continue to {targetPath}
        </a>
      </div>
    </div>
  );
}

function ProtectedRoute({ children, adminOnly = false }: { children: React.ReactNode, adminOnly?: boolean }) {
  const { user, loading, isAdmin, syncDemoSession } = useAuthSession();

  useEffect(() => {
    if (!user) {
      syncDemoSession();
    }
  }, [user, syncDemoSession]);

  if (loading) {
    return (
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
  }

  // Re-validate demo storage safely (clears corrupted or tampered entries automatically)
  const validDemoSession = user ? null : readDemoSession();
  const isAuthed = Boolean(user || validDemoSession);

  if (!isAuthed) {
    return <Navigate to="/login" replace />;
  }

  // Admin routes strictly require a Firebase-authenticated user verified via unified users/{uid}
  if (adminOnly && !isAdmin) {
    return <Navigate to="/dashboard" replace />;
  }

  return <>{children}</>;
}

function AppContent() {
  const { user, role, isAdmin } = useAuthSession();
  const location = useLocation();
  const navigate = useNavigate();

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

  const handleLogin = () => {
    navigate('/login');
  };

  const resolvedStoreId = role?.storeId || DEMO_STORE_ID;

  return (
    <ToastProvider>
      <Helmet>
        <link rel="canonical" href={`https://dukaanmitra.in${location.pathname}`} />
        <meta property="og:url" content={`https://dukaanmitra.in${location.pathname}`} />
        <meta property="og:image" content="https://dukaanmitra.in/logo.svg" />
        <meta name="twitter:image" content="https://dukaanmitra.in/logo.svg" />
      </Helmet>
      <Layout isAdmin={isAdmin} user={user} onLogin={handleLogin}>
      <ScrollToTop />
        <Suspense fallback={<RouteLoadingFallback />}>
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
          <Route path="/login" element={<LoginPage />} />
          <Route path="/auth" element={<LoginPage />} />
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

          {/* Retired Merchant & Storefront Routes -> Permanent Redirect to Unified Next.js App */}
          <Route path="/demo" element={<UnifiedNextRedirect targetPath="/demo" />} />
          <Route path="/dashboard" element={
            <ProtectedRoute>
              <UnifiedNextRedirect targetPath="/dashboard" />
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
        </Suspense>
      </Layout>
    </ToastProvider>
  );
}

export default function App() {
  return (
    <AuthSessionProvider>
      <AppContent />
    </AuthSessionProvider>
  );
}
