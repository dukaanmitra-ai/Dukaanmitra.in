export const MERCHANT_COPY = {
  landingWhyRetail: {
    heading: "Why Shopkeepers Choose DukaanMitra",
    benefits: [
      {
        icon: "💬",
        title: "Zero App Learning Curve",
        description:
          "Record sales, udhaar, and stock updates right inside WhatsApp using everyday Hindi, Hinglish, or English.",
      },
      {
        icon: "📊",
        title: "Automatic Daily Hisaab",
        description:
          "Your digital Munim totals daily sales, tracks pending customer balances, and flags low-stock items automatically.",
      },
    ],
    cardBadge: "Built for Indian Retail",
    cardTitle: "Made for Real Dukaan Workflows",
    cardBody:
      "Designed from day one for kirana stores, pharmacies, hardware shops, and local wholesalers across India—so you spend less time on paperwork and more time serving customers.",
    cardHighlights: [
      "Instant WhatsApp bills & udhaar reminders",
      "Real-time low-stock alerts before items run out",
      "Works on your existing phone with zero hardware cost",
    ],
  },
  dashboard: {
    customerPreferencePrefix: "Customer Preference",
    shelfScannerTitle: "Shelf Stock Scanner",
    shelfScannerSubtitle:
      "Snap a photo of your shelves to detect products and spot low-stock items automatically.",
    shelfScannerEmptyLine1: "Ready to scan your shelf photo.",
    shelfScannerEmptyLine2: "Take or upload a photo to check stock levels.",
    alertModalTitle: "Smart Follow-Up Assistant",
    alertModalCampaignPrefix: "Campaign",
    alertModalStatusBadge: "Ready to Send",
    alertModalLoadingText: "Drafting customer message...",
    chatReplyBadge: "Munim AI Reply",
  },
  whatsapp: {
    loadingStatus: "Opening your DukaanMitra dashboard...",
    demoBadge: "Interactive Demo",
    routingBadge: "Instant AI Reply",
    headerBadge: "Live Khata Sync",
    assistantUpdatedLabel: "Khata updated automatically",
  },
  login: {
    transparentPlansTitle: "Transparent Plans",
    transparentPlansSubtitle:
      "Simple, predictable pricing for every stage of your retail shop.",
    transparentPlansCaption: "Same price at checkout. No hidden fees.",
  },
} as const;

export const BANNED_JARGON_TOKENS: readonly string[] = [
  "JanSunwai 2.0",
  "JanSunwai",
  "Mem0g Context",
  "ODIN Edge-AI",
  "Waiting for ingress signal.",
  "Munim Logic Gate",
  "Simulation Protocol Active",
  "Agent Swarm Routed",
  "v2.0 Hyper-ledger",
  "Why Spatial Web?",
  "This isn't a retail product",
] as const;
