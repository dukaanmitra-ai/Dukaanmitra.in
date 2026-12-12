import { PlansCatalogData, BrandCopyCatalogData } from './catalog.schema';

export const DEFAULT_PLANS_CATALOG: PlansCatalogData = {
  currency: 'INR',
  trialPolicy: {
    trialDays: 14,
    summaryEn:
      'Khata Basic is free forever. Paid plans (Merchant Pro at ₹299/mo and Growth + Supply at ₹899/mo) include a 14-day free trial with transparent INR billing.',
    summaryHinglish:
      'Khata Basic hamesha ke liye free hai. Paid plans (Merchant Pro ₹299/mo aur Growth + Supply ₹899/mo) mein 14 din ka free trial aur saaf INR pricing milti hai.',
  },
  plans: [
    {
      id: 'khata-basic',
      name: 'Khata Basic',
      priceInr: 0,
      currency: 'INR',
      billingCycle: 'forever',
      priceLabel: 'Free Forever',
      shortLabel: 'Free',
      trialDays: 0,
      isFree: true,
      isPopular: false,
      badge: null,
      description: 'New shops adopting digital khata and WhatsApp billing.',
      features: [
        'Daily Khata & Ledger',
        'WhatsApp Transactions',
        'Basic EOD Reports',
        'Max 100 Entries/mo',
      ],
      ctaLabel: 'Get Started',
      active: true,
    },
    {
      id: 'merchant-pro',
      name: 'Merchant Pro',
      priceInr: 299,
      currency: 'INR',
      billingCycle: 'month',
      priceLabel: '₹299/mo',
      shortLabel: '₹299/mo',
      trialDays: 14,
      isFree: false,
      isPopular: true,
      badge: 'Most Popular',
      description: 'Growing shops aiming for faster billing and more footfall.',
      features: [
        'Unlimited Khata Entries',
        'Inventory Alerts via AI',
        'Google Business Setup',
        'GST-Ready Billing',
      ],
      ctaLabel: 'Pay ₹299',
      active: true,
    },
    {
      id: 'growth-supply',
      name: 'Growth + Supply',
      priceInr: 899,
      currency: 'INR',
      billingCycle: 'month',
      priceLabel: '₹899/mo',
      shortLabel: '₹899/mo',
      trialDays: 14,
      isFree: false,
      isPopular: false,
      badge: null,
      description: 'Established stores optimizing procurement and analytics.',
      features: [
        'B2B Supply Chain Leads',
        'Advanced FMCG Analytics',
        'Distributor Referrals',
        'Google Cloud DB Backup',
      ],
      ctaLabel: 'Pay ₹899',
      active: true,
    },
  ],
};

export const DEFAULT_BRAND_COPY_CATALOG: BrandCopyCatalogData = {
  brand: {
    monogram: 'D',
    wordmark: 'DukaanMitra',
    domain: 'dukaanmitra.in',
    taglineEn: 'Universal AI Business OS for Bharat MSMEs',
    taglineHinglish: 'Bharat ke MSMEs ke liye Aapka Digital Munim',
    announcementEn: "India's AI Business Operating System",
    announcementHinglish: 'Bharat ka AI Business Operating System',
    footerCopyright:
      '© 2026 DukaanMitra. Built for Bharat Retail & MSME Businesses. All Rights Reserved.',
    supportNote:
      'All plans include free onboarding and 24/7 WhatsApp support.',
  },
  locales: {
    en: {
      login: {
        title: 'DukaanMitra Merchant Portal',
        subtitle: 'Universal AI Business OS for Bharat MSMEs',
        liveInrBadge: 'Live INR Pricing',
        demoTitle: 'Instant 1-Click Demo Access',
        demoDescription:
          'No signup or password required! Explore the full merchant console, inventory insights, and digital Khata instantly:',
        demoCta: 'Launch Demo Merchant Dashboard',
        accountLoginTitle: 'Merchant Account Login',
        mobileEmailLabel: 'Mobile / Email',
        mobileEmailPlaceholder: '+91 98765 43210 or store@example.com',
        pinPasswordLabel: 'PIN / Password',
        signInCta: 'Sign In to Store',
        googleCta: 'Continue with Google',
        currentPlansHeading: 'Current Plans',
        viewFullPlansCta: 'View full plan details →',
      },
      pricing: {
        heading: 'Simple Pricing',
        subheading: 'Transparent & Scalable INR Plans',
        footnote:
          'Note: All plans include free onboarding and 24/7 WhatsApp support.',
        freeCta: 'Get Started',
      },
      dashboard: {
        loadingMessage: 'Opening your DukaanMitra store...',
        customerNotePrefix: 'Customer Note',
        autoReplyBadge: 'Suggested Reply',
        shelfScannerTitle: 'Smart Shelf Scanner',
        shelfScannerDescription:
          'Snap a photo of your shelves to automatically detect items and low-stock products.',
        shelfScannerEmptyTitle: 'Ready to scan your shelf photo.',
        shelfScannerEmptySubtitle: 'Tap Open Camera above to get started.',
        alertModalTitle: 'Smart Action Assistant',
        alertModalActionPrefix: 'Action',
        alertModalBadge: 'Smart Retail Assistant',
      },
      whatsapp: {
        demoBadge: 'Interactive WhatsApp Demo',
        heading: 'WhatsApp Munim',
        subtitle:
          'Try logging a sale (e.g. "Sent 2L milk to Ramesh for 120") or check your ledger in the dashboard after.',
        headerBadge: 'Live Digital Khata',
        statusOnline: 'Online & Ready',
        footerEncrypted: 'End-to-End Encrypted',
        footerAssistant: 'Smart Retail Assistant',
        welcomeMessage:
          "Namaste! I'm your DukaanMitra assistant. Send me a sale or ask about customer balances — I'll keep your khata updated.",
      },
    },
    hinglish: {
      login: {
        title: 'DukaanMitra Merchant Portal',
        subtitle: 'Bharat ke MSMEs ke liye Aapka Digital Munim',
        liveInrBadge: 'Live INR Pricing',
        demoTitle: '1-Click Instant Demo',
        demoDescription:
          'Bina signup ya password ke! Apna merchant dashboard, stock alerts aur digital Khata abhi dekhein:',
        demoCta: 'Demo Merchant Dashboard Kholein',
        accountLoginTitle: 'Merchant Account Login',
        mobileEmailLabel: 'Mobile / Email',
        mobileEmailPlaceholder: '+91 98765 43210 ya store@example.com',
        pinPasswordLabel: 'PIN / Password',
        signInCta: 'Store Mein Sign In Karein',
        googleCta: 'Google se Continue Karein',
        currentPlansHeading: 'Active Plans',
        viewFullPlansCta: 'Saare plans dekhein →',
      },
      pricing: {
        heading: 'Seedha aur Saaf Pricing',
        subheading: 'Har Dukaan ke liye Transparent INR Plans',
        footnote:
          'Note: Har plan mein free onboarding aur 24/7 WhatsApp support shaamil hai.',
        freeCta: 'Free Shuru Karein',
      },
      dashboard: {
        loadingMessage: 'Aapka DukaanMitra store khul raha hai...',
        customerNotePrefix: 'Customer Pasand',
        autoReplyBadge: 'Auto-Drafted Jawab',
        shelfScannerTitle: 'Smart Shelf Scanner',
        shelfScannerDescription:
          'Apni shelf ki photo lein aur kam hone wale saamaan ka turant pata lagayein.',
        shelfScannerEmptyTitle: 'Shelf scan karne ke liye taiyaar.',
        shelfScannerEmptySubtitle: 'Shuru karne ke liye Open Camera dabayein.',
        alertModalTitle: 'Smart Action Madad',
        alertModalActionPrefix: 'Kaam',
        alertModalBadge: 'Smart Retail Madad',
      },
      whatsapp: {
        demoBadge: 'Interactive WhatsApp Demo',
        heading: 'WhatsApp Munim',
        subtitle:
          'Ek sale likh kar dekhein (jaise "Ramesh ko 120 ka 2L doodh diya") aur dashboard mein khata check karein.',
        headerBadge: 'Live Digital Khata',
        statusOnline: 'Online & Taiyaar',
        footerEncrypted: 'End-to-End Surakshit',
        footerAssistant: 'Smart Retail Madad',
        welcomeMessage:
          'Namaste! Main aapka DukaanMitra Munim hoon. Sale bhejein ya kisi customer ka udhaar poochein — sab khata main yaad rakhunga.',
      },
    },
  },
};
