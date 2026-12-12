
import React, { useEffect, lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ErrorBoundary } from 'react-error-boundary';
import { ErrorFallback } from './components/ErrorFallback';
import { Card } from './components/ui/Card';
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
const StoreDashboard = lazyNamed(() => import('./components/StoreDashboard'), 'StoreDashboard');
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
  const withRouteErrorBoundary = (node: React.ReactNode, sectionName: string) => (
    <ErrorBoundary
      resetKeys={[location.pathname]}
      onError={(error) => {
        console.error(`[RouteErrorBoundary:${sectionName}] Render error:`, error);
      }}
      fallbackRender={(props) => (
        <ErrorFallback
          {...props}
          compact
          title={`${sectionName} couldn't load`}
          description="Something unexpected happened in this view. Try reloading this section or return to your dashboard."
          onReturnToDashboard={() => navigate('/dashboard')}
        />
      )}
    >
      {node}
    </ErrorBoundary>
  );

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
          <Route
            path="/demo"
            element={withRouteErrorBoundary(
              <UnifiedNextRedirect targetPath="/demo" />,
              'Store Dashboard'
            )}
          />
          <Route path="/dashboard" element={
            <ProtectedRoute>
              {withRouteErrorBoundary(
                <UnifiedNextRedirect targetPath="/dashboard" />,
                'Store Dashboard'
              )}
            </ProtectedRoute>
          } />
          <Route path="/whatsapp" element={
            <ProtectedRoute>
              {withRouteErrorBoundary(
                role?.storeId ? (
                  <div className="p-10 flex flex-col items-center justify-center min-h-screen bg-[radial-gradient(circle_at_top_right,rgba(99,102,241,0.05),transparent)]">
                    <div className="text-center mb-12 space-y-6 max-w-2xl">
                      <div className="inline-flex items-center px-4 py-2 bg-indigo-50 text-indigo-600 rounded-full text-[10px] font-black uppercase tracking-[0.3em] italic border-2 border-indigo-100 shadow-sm">
                        Simulation Protocol Active
                      </div>
                      <h2 className="text-5xl font-black text-slate-900 tracking-tighter italic uppercase leading-none">WhatsApp Munim AI</h2>
                      <p className="text-slate-500 font-bold italic opacity-70 underline decoration-indigo-200 decoration-offset-4">Try logging a sale (e.g. "Sent 2L milk to Ramesh for 120") or check your ledger in the dashboard after.</p>
                    </div>
                    <Card className="w-full max-w-2xl h-[700px] p-0 overflow-hidden shadow-[32px_32px_0px_0px_rgba(15,23,42,0.05)] border-4 border-slate-900 relative">
                       <div className="absolute inset-0 z-0 opacity-[0.03] pointer-events-none " />
                       <div className="relative z-10 h-full">
                          <WhatsAppSimulation storeId={role.storeId} />
                       </div>
                    </Card>
                    <div className="mt-12 flex gap-4">
                       <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-slate-400">
                          <div className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse" />
                          End-to-End Encrypted
                       </div>
                       <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-slate-400">
                          <div className="w-2 h-2 bg-indigo-500 rounded-full animate-pulse" />
                          Agent Swarm Routed
                       </div>
                    </div>
                  </div>
                ) : <div className="min-h-screen flex items-center justify-center font-black italic uppercase text-slate-400 text-2xl animate-pulse">Synchronizing Data...</div>,
                'WhatsApp Munim'
              )}
            </ProtectedRoute>
          } />

          {/* Admin Routes */}
          <Route path="/admin" element={
            <ProtectedRoute adminOnly>
              {withRouteErrorBoundary(<AdminDashboard />, 'Admin Dashboard')}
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
