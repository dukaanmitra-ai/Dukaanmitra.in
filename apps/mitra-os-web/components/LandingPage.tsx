import React, { useState, lazy, Suspense } from "react";
import { RazorpayCheckoutButton } from "./RazorpayCheckoutButton";
import { LeadCaptureModal } from "./LeadCaptureModal";
import { Link, useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { ChevronDown, Play } from "lucide-react";
import { DEFAULT_OG_IMAGE_URL } from "../lib/brandLinks";
import { Card } from "./ui/Card";
import { cn } from "../lib/utils";
import { HybridMovieWrapper } from "./HybridMovieWrapper";

const WhatsAppSimulation = lazy(() =>
  import("./WhatsAppSimulation").then((module) => ({
    default: module.WhatsAppSimulation,
  })),
);

const LandingPage: React.FC = () => {
  const navigate = useNavigate();
  const [isVideoPlaying, setIsVideoPlaying] = useState(false);
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(null);
  const [selectedFreePlan, setSelectedFreePlan] = useState<string | null>(null);

  const webPageSchema = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: "DukaanMitra AI OS",
    description:
      "India's AI WhatsApp Business Operating System for Retail Businesses",
    url: "https://dukaanmitra.in",
    primaryImageOfPage: {
      "@type": "ImageObject",
      url: "https://dukaanmitra.in/logo.svg",
    },
  };

  const localBusinessSchema = {
    "@context": "https://schema.org",
    "@type": "LocalBusiness",
    name: "DukaanMitra",
    image: "https://dukaanmitra.in/logo.svg",
    "@id": "https://dukaanmitra.in/#localbusiness",
    url: "https://dukaanmitra.in",
    priceRange: "₹",
    address: {
      "@type": "PostalAddress",
      addressCountry: "IN",
    },
  };

  const videoSchema = {
    "@context": "https://schema.org",
    "@type": "VideoObject",
    name: "DukaanMitra AI Demo",
    description:
      "Watch how DukaanMitra automates billing and udhaar recovery via WhatsApp.",
    thumbnailUrl: "https://dukaanmitra.in/logo.svg",
    uploadDate: "2024-01-01T08:00:00+08:00",
    contentUrl: "https://www.youtube.com/watch?v=AgjXUeejXDk",
  };

  const organizationSchema = {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": "https://dukaanmitra.in/#organization",
    name: "DukaanMitra",
    url: "https://dukaanmitra.in",
    logo: "https://dukaanmitra.in/logo.svg",
    description: "The AI Commerce Operating System for Indian Retail.",
  };

  const webSiteSchema = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": "https://dukaanmitra.in/#website",
    url: "https://dukaanmitra.in/",
    name: "DukaanMitra",
    description: "AI Commerce Operating System for Indian Retail",
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: "https://dukaanmitra.in/search?q={search_term_string}",
      },
      "query-input": "required name=search_term_string",
    },
  };

  const breadcrumbSchema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: "Home",
        item: "https://dukaanmitra.in/",
      },
    ],
  };

  const softwareSchema = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "@id": "https://dukaanmitra.in/#software",
    name: "DukaanMitra",
    operatingSystem: "Any",
    applicationCategory: "BusinessApplication",
    description:
      "India's AI Business Operating System for inventory businesses. Manage udhaar, sales, and inventory via WhatsApp.",
    softwareVersion: "2.0.0",
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "INR",
    },
    author: {
      "@type": "Person",
      name: "Amit Sharma",
    },
    featureList: [
      "WhatsApp Billing",
      "Inventory Management",
      "Udhaar Tracking",
      "Customer CRM",
      "AI Accounting",
      "GST Reports",
      "Analytics",
    ],
  };

  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "@id": "https://dukaanmitra.in/#faq",
    mainEntity: [
      {
        "@type": "Question",
        name: "How do I start using DukaanMitra?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Simply send 'START' to our WhatsApp number +91 63937 41171. No app download is required.",
        },
      },
      {
        "@type": "Question",
        name: "Is my data safe?",
        acceptedAnswer: {
          "@type": "Answer",
          text: "Yes, we use enterprise-grade encryption and secure cloud storage (Firebase) to ensure your shop's data is always protected.",
        },
      },
    ],
  };

  const howToSchema = {
    "@context": "https://schema.org",
    "@type": "HowTo",
    "@id": "https://dukaanmitra.in/#howto",
    name: "How to manage your inventory business with DukaanMitra",
    description:
      "A simple 3-step guide to digitizing your shop using WhatsApp.",
    step: [
      {
        "@type": "HowToStep",
        name: "Send START to WhatsApp",
        text: "Message 'START' to +91 63937 41171 to activate your digital Munim.",
        url: "https://dukaanmitra.in/#start",
      },
      {
        "@type": "HowToStep",
        name: "Log your first transaction",
        text: "Type a simple message like 'Rahul 500 Sugar' to record a sale or udhaar.",
        url: "https://dukaanmitra.in/#log",
      },
      {
        "@type": "HowToStep",
        name: "View your EOD report",
        text: "Receive an automated summary of your daily sales and pending udhaar every evening.",
        url: "https://dukaanmitra.in/#report",
      },
    ],
  };

  const productSchema = {
    "@context": "https://schema.org",
    "@type": "Product",
    "@id": "https://dukaanmitra.in/#product",
    name: "DukaanMitra AI Business OS",
    image: "https://dukaanmitra.in/logo.svg",
    description:
      "AI-powered WhatsApp Business OS for Indian inventory businesses.",
    brand: {
      "@type": "Brand",
      name: "DukaanMitra",
    },
    aggregateRating: {
      "@type": "AggregateRating",
      ratingValue: "4.9",
      reviewCount: "1250",
    },
    review: [
      {
        "@type": "Review",
        reviewRating: {
          "@type": "Rating",
          ratingValue: "5",
          bestRating: "5",
        },
        author: {
          "@type": "Person",
          name: "Rajesh Traders",
        },
      },
    ],
    offers: {
      "@type": "AggregateOffer",
      offerCount: "3",
      lowPrice: "0",
      highPrice: "899",
      priceCurrency: "INR",
    },
  };

  const topFaqs = [
    {
      q: "What is DukaanMitra?",
      a: "DukaanMitra is an AI-powered WhatsApp Business Operating System designed specifically for Indian Retailers, Shopkeepers and MSMEs to manage billing, inventory, and udhaar automatically.",
    },
    {
      q: "How does WhatsApp Billing work?",
      a: "You simply type a message like 'Ramesh 500 Sugar' and our AI Munim automatically generates a professional GST or non-GST bill and sends it to the customer's WhatsApp instantly.",
    },
    {
      q: "Can I manage inventory with it?",
      a: "Yes, every time you log a sale, the AI automatically deducts the items from your inventory and alerts you when stock is low, preventing stockouts.",
    },
    {
      q: "Can AI read Hindi or Hinglish?",
      a: "Absolutely. DukaanMitra's AI is trained on Indian local dialects and perfectly understands Hinglish (e.g., '2 kilo aalu udhaar') and updates the ledger accurately.",
    },
    {
      q: "How is DukaanMitra different from traditional POS?",
      a: "Traditional POS requires expensive hardware and training. DukaanMitra works 100% inside WhatsApp using natural chat, saving you hardware costs and daily effort.",
    },
    {
      q: "How do I start using DukaanMitra?",
      a: "Simply send 'START' to our official WhatsApp number. No app download is required to begin managing your shop.",
    },
  ];

  const features = [
    {
      title: "WhatsApp-First",
      desc: "Manage your entire shop via WhatsApp—no app needed.",
      benefit: "Zero learning curve, high adoption.",
      icon: "📱",
      link: "/whatsapp-ai",
    },
    {
      title: "AI-Powered Munim",
      desc: "Type 'Rahul 500 Chini' and let AI extract customer, amount, and item.",
      benefit: "Saves time, reduces errors.",
      icon: "🧠",
      link: "/billing",
    },
    {
      title: "Auto Ledger",
      desc: "Every transaction updates Google Sheets/SQL in real time.",
      benefit: "Always accurate books, no manual entry.",
      icon: "📑",
      link: "/inventory",
    },
    {
      title: "Udhaar Tracking",
      desc: "Instant udhaar statements for customers.",
      benefit: "Reduces defaults, builds trust.",
      icon: "📄",
      link: "/udhaar",
    },
    {
      title: "Daily Reports",
      desc: "End-of-day sales, udhaar, and inventory summaries sent via WhatsApp.",
      benefit: "Stay informed without effort.",
      icon: "📊",
      link: "/analytics",
    },
    {
      title: "Retail Intel",
      desc: "AI-driven insights on stock trends and customer behavior.",
      benefit: "Make data-backed decisions.",
      icon: "💡",
      link: "/crm",
    },
  ];

  const pricing = [
    {
      name: "Khata Basic",
      price: "Free Forever",
      features: [
        "100 transactions/mo",
        "Basic udhaar tracking",
        "WhatsApp reports",
      ],
      bestFor: "New shops adopting digital.",
    },
    {
      name: "Merchant Pro",
      price: "₹299/mo",
      features: [
        "Unlimited transactions",
        "Inventory alerts",
        "Google Business Setup",
        "GST-Ready Billing",
      ],
      bestFor: "Growing businesses aiming for more footfall.",
    },
    {
      name: "Growth + Supply",
      price: "₹899/mo",
      features: [
        "Advanced Analytics",
        "B2B Supply chain leads",
        "Google Cloud Backup",
        "Distributor Referrals",
      ],
      bestFor: "Established businesses wanting to optimize procurement.",
    },
  ];

  return (
    <HybridMovieWrapper>
      <div className="flex flex-col min-h-screen bg-white">
        <Helmet>
          <title>
            DukaanMitra — India's AI Business Operating System | Zero Install
          </title>
          <meta
            name="description"
            content="Transform your business with DukaanMitra - India's AI Business Operating System. Manage udhaar, sales, and inventory via WhatsApp. Zero app install needed."
          />
          <meta
            name="keywords"
            content="WhatsApp OS, AI Business OS, Inventory Management, dukaan management app, AI Business software, India business OS"
          />
          <meta
            property="og:title"
            content="DukaanMitra — India's AI Business Operating System"
          />
          <meta
            property="og:description"
            content="India's AI Business Operating System for inventory businesses. Manage udhaar, sales, and inventory via WhatsApp."
          />
          <meta property="og:type" content="website" />
          <meta property="og:url" content="https://dukaanmitra.in/" />
          <meta property="og:image" content={DEFAULT_OG_IMAGE_URL} />
          <meta property="og:image:width" content="1200" />
          <meta property="og:image:height" content="630" />
          <meta
            name="twitter:image"
            content={DEFAULT_OG_IMAGE_URL}
          />
          <meta property="og:site_name" content="DukaanMitra" />
          <meta name="twitter:card" content="summary_large_image" />
          <meta
            name="twitter:title"
            content="DukaanMitra — India's AI Business Operating System"
          />
          <meta
            name="twitter:description"
            content="Manage your inventory business via WhatsApp with AI."
          />

          <script type="application/ld+json">
            {JSON.stringify(organizationSchema)}
          </script>
          <script type="application/ld+json">
            {JSON.stringify(webSiteSchema)}
          </script>
          <script type="application/ld+json">
            {JSON.stringify(breadcrumbSchema)}
          </script>
          <script type="application/ld+json">
            {JSON.stringify(webPageSchema)}
          </script>
          <script type="application/ld+json">
            {JSON.stringify(localBusinessSchema)}
          </script>
          <script type="application/ld+json">
            {JSON.stringify(productSchema)}
          </script>
          <script type="application/ld+json">
            {JSON.stringify(videoSchema)}
          </script>
          <script type="application/ld+json">
            {JSON.stringify(softwareSchema)}
          </script>
          <script type="application/ld+json">
            {JSON.stringify(faqSchema)}
          </script>
          <script type="application/ld+json">
            {JSON.stringify(howToSchema)}
          </script>
        </Helmet>

        {/* 1. Hero Section */}
        <section className="min-h-[calc(100vh-5rem)] flex items-center bg-gradient-to-br from-[#1e3a8a] via-[#2541b2] to-[#3730a3] text-white relative overflow-hidden">
          <div className="max-w-7xl mx-auto px-6 lg:px-8 py-10 lg:py-12 w-full grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center relative z-10">
            <div className="lg:col-span-7 space-y-6">
              <h1 className="text-4xl sm:text-5xl lg:text-[3.25rem] font-extrabold text-white leading-[1.15] tracking-tight">
                India&apos;s AI WhatsApp
                <br />
                Business <span className="text-emerald-400">Operating System</span>
                <br />
                for Retail
                <br />
                Businesses
              </h1>
              <p className="text-lg sm:text-xl text-indigo-100/90 font-normal leading-relaxed max-w-xl">
                Manage Billing, Inventory, Udhaar, CRM, Orders and Business
                Operations through WhatsApp AI.
              </p>
              <div className="flex flex-wrap items-center gap-4 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    const el = document.getElementById("pricing");
                    el?.scrollIntoView({ behavior: "smooth" });
                  }}
                  className="inline-flex items-center justify-center bg-white hover:bg-indigo-50 text-indigo-950 font-bold text-base px-8 py-3.5 rounded-xl shadow-lg transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-400"
                >
                  Start Free
                </button>
                <button
                  type="button"
                  onClick={() => navigate("/demo")}
                  className="inline-flex items-center justify-center bg-transparent hover:bg-white/10 text-white border-2 border-white/40 hover:border-white font-semibold text-base px-8 py-3.5 rounded-xl transition-all focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-400"
                >
                  Open Demo
                </button>
              </div>
            </div>

            <div className="lg:col-span-5 flex justify-center lg:justify-end">
              <div className="w-[320px] sm:w-[340px] bg-slate-900 rounded-[2.75rem] p-3 border-[4px] border-slate-700/80 shadow-[0_25px_50px_-12px_rgba(15,23,42,0.55)] relative">
                <div className="w-28 h-5 bg-slate-950 rounded-b-2xl mx-auto mb-1 flex items-center justify-center">
                  <div className="w-10 h-1 bg-slate-800 rounded-full" />
                </div>
                <div className="bg-[#efe7de] rounded-[2rem] overflow-hidden border border-slate-800 h-[470px] flex flex-col relative z-10 pointer-events-auto">
                  <Suspense
                    fallback={
                      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
                        <div className="w-12 h-12 bg-indigo-600 rounded-2xl flex items-center justify-center shadow-[4px_4px_0px_0px_rgba(15,23,42,1)] animate-bounce mb-4">
                          <span className="text-white text-xl font-black italic">
                            D
                          </span>
                        </div>
                        <p className="text-slate-700 font-bold text-xs uppercase tracking-widest animate-pulse">
                          Loading WhatsApp Munim...
                        </p>
                      </div>
                    }
                  >
                    <WhatsAppSimulation storeId="demo-mode" />
                  </Suspense>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 2. Click-to-Play Product Demo Video Section */}
        <section className="py-20 px-6 lg:px-8 bg-slate-50 border-b border-slate-200">
          <div className="max-w-5xl mx-auto space-y-10 text-center">
            <div className="space-y-3">
              <h2 className="text-3xl md:text-5xl font-black italic tracking-tight text-slate-900 uppercase">
                See How It Works
              </h2>
              <p className="text-lg font-medium text-slate-600">
                Watch the product demo of DukaanMitra AI in action.
              </p>
            </div>

            <div className="relative rounded-3xl overflow-hidden shadow-2xl border-4 border-slate-900 aspect-video bg-slate-950">
              {isVideoPlaying ? (
                <iframe
                  width="100%"
                  height="100%"
                  src="https://www.youtube.com/embed/AgjXUeejXDk?autoplay=1&rel=0"
                  title="DukaanMitra AI Demo"
                  frameBorder="0"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setIsVideoPlaying(true)}
                  aria-label="Play DukaanMitra AI product demo video"
                  className="group relative w-full h-full flex flex-col items-center justify-center gap-6 bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white p-8 cursor-pointer focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-emerald-400"
                >
                  <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-emerald-400 text-slate-950 flex items-center justify-center shadow-[0_0_40px_rgba(52,211,153,0.45)] group-hover:scale-110 transition-transform">
                    <Play className="w-9 h-9 sm:w-10 sm:h-10 fill-current ml-1" />
                  </div>
                  <div className="space-y-2 max-w-lg">
                    <p className="text-xl sm:text-2xl font-extrabold tracking-tight">
                      Watch DukaanMitra AI Demo
                    </p>
                    <p className="text-sm text-indigo-200/80 font-medium">
                      Click to load YouTube walkthrough — automated billing,
                      inventory &amp; udhaar recovery via WhatsApp
                    </p>
                  </div>
                </button>
              )}
            </div>
          </div>
        </section>

        {/* 3. Key Features Section */}
        <section id="features" className="py-24 px-6 lg:px-8 bg-white">
          <div className="max-w-7xl mx-auto space-y-16">
            <div className="text-center space-y-4">
              <h2 className="text-3xl sm:text-4xl md:text-5xl font-black italic tracking-tight uppercase text-slate-900">
                Key Features
              </h2>
              <p className="text-base sm:text-lg text-indigo-600 font-bold tracking-widest uppercase">
                Designed for the Bharat Retail Ecosystem
              </p>
            </div>

            <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-8">
              {features.map((f, i) => (
                <Link
                  to={f.link}
                  key={i}
                  className="block rounded-3xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
                >
                  <Card className="p-8 space-y-6 group hover:bg-indigo-600 transition-all duration-300 border-b-4 border-slate-900 hover:border-indigo-900 relative h-full">
                    <div className="w-14 h-14 bg-indigo-50 rounded-2xl flex items-center justify-center text-3xl shadow-inner group-hover:scale-105 transition-transform group-hover:bg-white/20">
                      {f.icon}
                    </div>
                    <div className="space-y-3">
                      <h3 className="text-2xl font-black italic tracking-tight text-slate-900 group-hover:text-white leading-tight">
                        {f.title}
                      </h3>
                      <p className="text-base text-slate-600 group-hover:text-indigo-50 font-medium">
                        {f.desc}
                      </p>
                      <div className="pt-4 border-t border-slate-100 group-hover:border-indigo-400">
                        <p className="text-[10px] font-black uppercase tracking-[0.25em] text-indigo-600 group-hover:text-white mb-1">
                          Bharat Advantage
                        </p>
                        <p className="text-sm font-bold text-slate-800 group-hover:text-white">
                          {f.benefit}
                        </p>
                      </div>
                    </div>
                  </Card>
                </Link>
              ))}
            </div>
          </div>
        </section>

        {/* 4. Pricing Section */}
        <section
          id="pricing"
          className="py-24 px-6 lg:px-8 bg-slate-50 border-y border-slate-200"
        >
          <div className="max-w-7xl mx-auto space-y-16">
            <div className="text-center space-y-4">
              <h2 className="text-3xl sm:text-4xl md:text-5xl font-black italic tracking-tight uppercase text-slate-900">
                Simple Pricing
              </h2>
              <p className="text-base sm:text-lg text-indigo-600 font-bold tracking-widest uppercase">
                Transparent &amp; Scalable Plans
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8 items-stretch">
              {pricing.map((p, i) => (
                <Card
                  key={i}
                  className={cn(
                    "p-8 flex flex-col border-b-8 transition-all duration-300 relative overflow-hidden h-full",
                    p.name === "Growth + Supply"
                      ? "bg-slate-900 text-white border-indigo-500 shadow-2xl"
                      : "bg-white text-slate-900 border-slate-200 shadow-lg",
                  )}
                >
                  <div className="mb-8">
                    <h3 className="text-xl font-black italic tracking-tight uppercase mb-3 opacity-80 leading-none">
                      {p.name}
                    </h3>
                    <div className="flex flex-col">
                      <span className="text-4xl font-black italic tracking-tighter">
                        {p.price}
                      </span>
                      <span
                        className={cn(
                          "text-[10px] font-black uppercase tracking-[0.25em] mt-1 italic",
                          p.name === "Growth + Supply"
                            ? "text-muted-on-dark"
                            : "text-muted-on-light",
                        )}
                      >
                        per shop / month
                      </span>
                    </div>
                  </div>
                  <div className="flex-1 space-y-4 mb-8">
                    {p.features.map((feat, j) => (
                      <div key={j} className="flex items-center gap-3">
                        <div className="w-5 h-5 bg-emerald-500/20 text-emerald-500 rounded-full flex items-center justify-center text-[10px] font-black shrink-0">
                          ✓
                        </div>
                        <span className="text-sm font-semibold opacity-90 tracking-tight">
                          {feat}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="space-y-5">
                    <div
                      className={cn(
                        "p-4 rounded-2xl border italic",
                        p.name === "Growth + Supply"
                          ? "bg-white/5 border-white/10"
                          : "bg-slate-50 border-slate-100",
                      )}
                    >
                      <p
                        className={cn(
                          "text-[9px] font-black uppercase tracking-widest mb-1",
                          p.name === "Growth + Supply"
                            ? "text-muted-on-dark"
                            : "text-muted-on-light",
                        )}
                      >
                        Mission Fit
                      </p>
                      <p className="text-xs font-bold tracking-tight leading-relaxed">
                        {p.bestFor}
                      </p>
                    </div>
                    {p.price === "Free Forever" ? (
                      <button
                        type="button"
                        onClick={() => setSelectedFreePlan(p.name)}
                        className="flex items-center justify-center w-full h-14 rounded-2xl bg-slate-200 hover:bg-slate-300 text-slate-900 transition-colors italic tracking-tight font-black text-sm uppercase focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
                      >
                        CHOOSE THIS PLAN ➔
                      </button>
                    ) : (
                      <RazorpayCheckoutButton
                        amount={parseInt(p.price.replace(/[^0-9]/g, ""), 10)}
                        planName={p.name}
                        sourceRoute="/#pricing"
                        className={cn(
                          "w-full h-14 rounded-2xl transition-colors italic tracking-tight font-black text-sm uppercase",
                          p.name === "Growth + Supply"
                            ? "bg-indigo-600 hover:bg-indigo-500 text-white"
                            : "bg-slate-200 hover:bg-slate-300 text-slate-900",
                        )}
                      />
                    )}
                  </div>
                </Card>
              ))}
            </div>
            <p className="text-center text-muted-on-light font-medium">
              Note: All plans include free onboarding and 24/7 WhatsApp support.
            </p>
          </div>
        </section>

        {/* 5. Collapsible FAQ Section */}
        <section id="faq" className="py-24 px-6 lg:px-8 bg-white">
          <div className="max-w-3xl mx-auto space-y-12">
            <div className="text-center space-y-3">
              <h2 className="text-3xl sm:text-4xl md:text-5xl font-black italic tracking-tight uppercase text-slate-900">
                Common Questions
              </h2>
              <p className="text-base sm:text-lg text-indigo-600 font-bold tracking-widest uppercase">
                Quick Answers Before You Start
              </p>
            </div>

            <div className="divide-y divide-slate-200 border-y border-slate-200">
              {topFaqs.map((faq, i) => {
                const isOpen = openFaqIndex === i;
                const triggerId = `faq-trigger-${i}`;
                const panelId = `faq-panel-${i}`;
                return (
                  <div key={i} className="py-2">
                    <h3>
                      <button
                        type="button"
                        id={triggerId}
                        aria-expanded={isOpen}
                        aria-controls={panelId}
                        onClick={() => setOpenFaqIndex(isOpen ? null : i)}
                        className="w-full py-4 px-2 flex items-center justify-between gap-4 text-left font-bold text-lg text-slate-900 hover:text-indigo-700 transition-colors rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
                      >
                        <span>{faq.q}</span>
                        <ChevronDown
                          className={cn(
                            "w-5 h-5 shrink-0 text-slate-500 transition-transform duration-200",
                            isOpen && "rotate-180 text-indigo-600",
                          )}
                          aria-hidden="true"
                        />
                      </button>
                    </h3>
                    {isOpen && (
                      <div
                        id={panelId}
                        role="region"
                        aria-labelledby={triggerId}
                        className="px-2 pb-4 text-slate-600 leading-relaxed font-medium"
                      >
                        {faq.a}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="text-center pt-2">
              <Link
                to="/faq"
                className="inline-flex items-center gap-2 text-indigo-600 hover:text-indigo-800 font-bold text-base underline decoration-indigo-300 underline-offset-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 rounded"
              >
                View all frequently asked questions →
              </Link>
            </div>
          </div>
        </section>

        <LeadCaptureModal
          isOpen={selectedFreePlan !== null}
          onClose={() => setSelectedFreePlan(null)}
          planName={selectedFreePlan || "Khata Basic"}
          sourceRoute="/#pricing"
          ctaAction="whatsapp_handoff"
          title="Start Your Free Khata Trial"
          subtitle="Share your WhatsApp number so our onboarding team can activate Khata Basic and connect you on WhatsApp."
          submitLabel="Start Free Trial"
        />
      </div>
    </HybridMovieWrapper>
  );
};

export default LandingPage;
