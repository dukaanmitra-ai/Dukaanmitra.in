import type {Metadata} from 'next';
import '../globals.css';
import { cn } from "@/lib/utils";
import Header from '@/components/layout/header';
import Footer from '@/components/layout/footer';
import { SkipLink } from '@/components/layout/skip-link';
import { Toaster } from "@/components/ui/toaster"
import { FirebaseClientProvider } from '@/firebase/client-provider';
import { ThemeProvider } from '@/components/theme-provider';
import HoldVerificationGate from '@/components/security/hold-verification-gate';
import { AnalyticsProvider } from '@/components/analytics/analytics-provider';
import {NextIntlClientProvider} from 'next-intl';
import {getMessages, getTranslations, setRequestLocale} from 'next-intl/server';
import {routing} from '@/i18n/routing';
import {notFound} from 'next/navigation';
import { MarketingWidgets } from '@/components/layout/marketing-widgets';

export async function generateMetadata({params: {locale}}: {params: {locale: string}}): Promise<Metadata> {
  const resolvedLocale = routing.locales.includes(locale as (typeof routing.locales)[number])
    ? (locale as (typeof routing.locales)[number])
    : routing.defaultLocale;
  const t = await getTranslations({locale: resolvedLocale, namespace: 'Metadata'});
 
  return {
    title: t('title'),
    description: t('description'),
    keywords: 'digital khata, udhaar app, kirana software, WhatsApp Munim, Kirana Billing, Udhaar Ledger, Indian Shop AI, MitraOS, Retail Intelligence India, GST Billing WhatsApp, Digital Manual Book',
    authors: [{ name: 'MitraOS Team' }],
    openGraph: {
      url: 'https://dukaanmitra.in',
      type: 'website',
      title: t('title'),
      description: t('description'),
      images: [
          {
              url: 'https://images.unsplash.com/photo-1620752763329-37f6d5c5b9f3?crop=entropy&cs=tinysrgb&fit=max&fm=jpg&ixid=M3w3NDE5ODJ8MHwxfHNlYXJjaHwxfHxraXJhbmElMjBzdG9yZSUyMG93bmVyJTIwcGhvbmV8ZW58MHx8fHwxNzcwMjE3OTM0fDA&ixlib=rb-4.1.0&q=80&w=1200&h=630',
              width: 1200,
              height: 630,
              alt: 'DukaanMitra - The Digital Manual Book.',
          }
      ],
      siteName: 'MitraOS',
    },
    twitter: {
      card: 'summary_large_image',
      title: t('title'),
      description: t('description'),
      images: ['https://images.unsplash.com/photo-1620752763329-37f6d5c5b9f3?crop=entropy&cs=tinysrgb&fit=max&fm=jpg&ixid=M3w3NDE5ODJ8MHwxfHNlYXJjaHwxfHxraXJhbmElMjBzdG9yZSUyMG93bmVyJTIwcGhvbmV8ZW58MHx8fHwxNzcwMjE3OTM0fDA&ixlib=rb-4.1.0&q=80&w=1200&h=630'],
    },
  };
}

export function generateStaticParams() {
  return routing.locales.map((locale) => ({locale}));
}

export default async function RootLayout({
  children,
  params: {locale}
}: {
  children: React.ReactNode;
  params: {locale: string};
}) {
  // Ensure that the incoming `locale` is valid
  if (!routing.locales.includes(locale as (typeof routing.locales)[number])) {
    notFound();
  }
  const resolvedLocale = locale as (typeof routing.locales)[number];

  setRequestLocale(resolvedLocale);

  // Provide only public/shared namespaces to the root client bundle so
  // dashboard strings do not inflate the public landing payload.
  const allMessages = await getMessages();
  const { Dashboard: _dashboardMessages, ...publicMessages } = allMessages;
  const tA11y = await getTranslations({locale: resolvedLocale, namespace: 'Accessibility'});

  // JSON-LD Structured Data for SEO
  const jsonLd = [
    {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      "name": "DukaanMitra (MitraOS)",
      "description": "AI-Powered WhatsApp Digital Munim and Udhaar App for Indian Kirana Stores.",
      "url": "https://dukaanmitra.in",
      "applicationCategory": "BusinessApplication",
      "operatingSystem": "All",
      "offers": {
        "@type": "AggregateOffer",
        "offerCount": "3",
        "lowPrice": "0",
        "highPrice": "899",
        "priceCurrency": "INR"
      },
      "author": {
        "@type": "Organization",
        "name": "MitraOS Technologies"
      }
    },
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      "name": "DukaanMitra",
      "operatingSystem": "Any",
      "applicationCategory": "BusinessApplication",
      "description": "India's first AI-powered WhatsApp Munim for Kirana stores. Manage udhaar, sales, and inventory via WhatsApp.",
      "softwareVersion": "2.0.0",
      "offers": {
        "@type": "Offer",
        "price": "0",
        "priceCurrency": "INR"
      },
      "author": {
        "@type": "Person",
        "name": "Amit Sharma"
      },
      "featureList": [
        "WhatsApp-First Interface",
        "AI-Powered Transaction Extraction",
        "Automated Ledger Management",
        "Real-time Udhaar Tracking",
        "Daily Sales Reports",
        "Retail Intelligence Insights"
      ]
    },
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "mainEntity": [
        {
          "@type": "Question",
          "name": "How do I start using DukaanMitra?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "Simply send 'START' to our WhatsApp number +91 63937 41171. No app download is required."
          }
        },
        {
          "@type": "Question",
          "name": "Is my data safe?",
          "acceptedAnswer": {
            "@type": "Answer",
            "text": "Yes, we use enterprise-grade encryption and secure cloud storage (Firebase) to ensure your shop's data is always protected."
          }
        }
      ]
    }
  ];

  return (
    <html lang={locale} className="!scroll-smooth" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,100..900;1,9..144,100..900&family=Inter:wght@400;500;700&family=Noto+Sans+Devanagari:wght@400;500;600;700;800&family=Space+Mono:ital,wght@0,400;0,700;1,400;1,700&display=swap" rel="stylesheet" />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </head>
      <body className={cn("font-sans antialiased", "min-h-screen")}>
        <NextIntlClientProvider locale={resolvedLocale} messages={publicMessages}>
          <ThemeProvider
              attribute="class"
              defaultTheme="system"
              enableSystem
              disableTransitionOnChange
          >
              <FirebaseClientProvider>
                  <AnalyticsProvider />
                  <HoldVerificationGate>
                    <SkipLink label={tA11y('skipToMain')} />
                    <Header />
                    <main
                      id="main-content"
                      tabIndex={-1}
                      className="flex-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
                    >
                      {children}
                    </main>
                    <Footer />
                    <MarketingWidgets />
                    <Toaster />
                  </HoldVerificationGate>
              </FirebaseClientProvider>
          </ThemeProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
