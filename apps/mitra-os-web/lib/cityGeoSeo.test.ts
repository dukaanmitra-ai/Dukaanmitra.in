import { describe, expect, it } from "vitest";
import {
  buildBreadcrumbSchema,
  buildFaqSchema,
  buildLocalBusinessSchema,
  resolveCityCoords,
} from "./cityGeoSeo";

function referenceHashCoords(cityName: string): { lat: number; lng: number } {
  const normalized = cityName.toLowerCase().trim();
  let tempHash = 0;
  for (let i = 0; i < normalized.length; i++) {
    tempHash = (tempHash << 5) - tempHash + normalized.charCodeAt(i);
    tempHash |= 0;
  }
  const factorLat = Math.abs(tempHash % 1000) / 1000;
  const factorLng = Math.abs((tempHash >> 3) % 1000) / 1000;
  return {
    lat: Math.round((12 + factorLat * 18) * 10000) / 10000,
    lng: Math.round((72 + factorLng * 15) * 10000) / 10000,
  };
}

describe("resolveCityCoords", () => {
  const expectedKnownCoords: Record<string, { lat: number; lng: number }> = {
    mumbai: { lat: 19.076, lng: 72.8777 },
    delhi: { lat: 28.7041, lng: 77.1025 },
    bangalore: { lat: 12.9716, lng: 77.5946 },
    bengaluru: { lat: 12.9716, lng: 77.5946 },
    hyderabad: { lat: 17.385, lng: 78.4867 },
    ahmedabad: { lat: 23.0225, lng: 72.5714 },
    chennai: { lat: 13.0827, lng: 80.2707 },
    kolkata: { lat: 22.5726, lng: 88.3639 },
    pune: { lat: 18.5204, lng: 73.8567 },
    surat: { lat: 21.1702, lng: 72.8311 },
    jaipur: { lat: 26.9124, lng: 75.7873 },
    lucknow: { lat: 26.8467, lng: 80.9462 },
    kanpur: { lat: 26.4499, lng: 80.3319 },
    patna: { lat: 25.5941, lng: 85.1376 },
    indore: { lat: 22.7196, lng: 75.8577 },
    bhopal: { lat: 23.2599, lng: 77.4126 },
    ludhiana: { lat: 30.901, lng: 75.8573 },
    varanasi: { lat: 25.3176, lng: 82.9739 },
    agra: { lat: 27.1767, lng: 78.0081 },
    saharanpur: { lat: 29.964, lng: 77.546 },
    gurgaon: { lat: 28.4595, lng: 77.0266 },
    gurugram: { lat: 28.4595, lng: 77.0266 },
    noida: { lat: 28.5355, lng: 77.391 },
  };

  it("returns exact coordinates for all 23 known cities", () => {
    expect(Object.keys(expectedKnownCoords)).toHaveLength(23);
    for (const [city, expected] of Object.entries(expectedKnownCoords)) {
      expect(resolveCityCoords(city)).toEqual(expected);
    }
  });

  it("normalizes casing and surrounding whitespace for known cities", () => {
    expect(resolveCityCoords("  Mumbai  ")).toEqual({
      lat: 19.076,
      lng: 72.8777,
    });
    expect(resolveCityCoords("BENGALURU")).toEqual({
      lat: 12.9716,
      lng: 77.5946,
    });
    expect(resolveCityCoords("\tNew? No, Gurugram\n".split(", ")[1])).toEqual({
      lat: 28.4595,
      lng: 77.0266,
    });
  });

  it("computes deterministic hash fallback coordinates for unknown cities", () => {
    for (const unknownCity of ["Coimbatore", "Kochi", "Nashik", "Austin", ""]) {
      const expected = referenceHashCoords(unknownCity);
      const first = resolveCityCoords(unknownCity);
      const second = resolveCityCoords(`  ${unknownCity.toUpperCase()}  `);
      expect(first).toEqual(expected);
      expect(second).toEqual(expected);
      expect(first.lat).toBeGreaterThanOrEqual(12);
      expect(first.lat).toBeLessThanOrEqual(30);
      expect(first.lng).toBeGreaterThanOrEqual(72);
      expect(first.lng).toBeLessThanOrEqual(87);
    }
  });

  it("does not collide with Object.prototype property names", () => {
    expect(resolveCityCoords("constructor")).toEqual(
      referenceHashCoords("constructor"),
    );
    expect(resolveCityCoords("toString")).toEqual(
      referenceHashCoords("toString"),
    );
  });
});

describe("buildLocalBusinessSchema", () => {
  it("matches pre-refactor CityPage JSON-LD byte-for-byte (known city)", () => {
    const canonicalUrl = "https://dukaanmitra.in/solutions/retail-ai-mumbai";
    const coords = resolveCityCoords("Mumbai");
    const actual = buildLocalBusinessSchema({
      canonicalUrl,
      cityName: "Mumbai",
      addressRegion: "Maharashtra",
      description:
        "Voice-powered automated AI accounting, WhatsApp billing, inventory trackers and automated ledger entries specialized for merchants from Mumbai, India.",
      coords,
    });

    const expected = {
      "@context": "https://schema.org",
      "@type": "LocalBusiness",
      "@id": "https://dukaanmitra.in/solutions/retail-ai-mumbai#local-business",
      name: "DukaanMitra AI Retail & CRM - Mumbai",
      image: "https://dukaanmitra.in/assets/logo.svg",
      description:
        "Voice-powered automated AI accounting, WhatsApp billing, inventory trackers and automated ledger entries specialized for merchants from Mumbai, India.",
      telephone: "+919876543210",
      url: "https://dukaanmitra.in/solutions/retail-ai-mumbai",
      priceRange: "₹₹",
      address: {
        "@type": "PostalAddress",
        addressLocality: "Mumbai",
        addressRegion: "Maharashtra",
        addressCountry: "IN",
      },
      geo: {
        "@type": "GeoCoordinates",
        latitude: 19.076,
        longitude: 72.8777,
      },
      openingHoursSpecification: {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: [
          "Monday",
          "Tuesday",
          "Wednesday",
          "Thursday",
          "Friday",
          "Saturday",
          "Sunday",
        ],
        opens: "00:00",
        closes: "23:59",
      },
    };

    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
  });

  it("matches pre-refactor GlobalCityPage JSON-LD byte-for-byte (unknown city)", () => {
    const canonicalUrl =
      "https://dukaanmitra.in/solutions/india/kerala/kochi";
    const coords = resolveCityCoords("Kochi");
    const actual = buildLocalBusinessSchema({
      canonicalUrl,
      cityName: "Kochi",
      addressRegion: "Kerala",
      description:
        "DukaanMitra voice-powered WhatsApp accounting, smart billing & automated ledger management service personalized for merchants from Kochi, Kerala.",
      coords,
    });

    const expectedCoords = referenceHashCoords("Kochi");
    const expected = {
      "@context": "https://schema.org",
      "@type": "LocalBusiness",
      "@id":
        "https://dukaanmitra.in/solutions/india/kerala/kochi#local-business",
      name: "DukaanMitra AI Retail & CRM - Kochi",
      image: "https://dukaanmitra.in/assets/logo.svg",
      description:
        "DukaanMitra voice-powered WhatsApp accounting, smart billing & automated ledger management service personalized for merchants from Kochi, Kerala.",
      telephone: "+919876543210",
      url: "https://dukaanmitra.in/solutions/india/kerala/kochi",
      priceRange: "₹₹",
      address: {
        "@type": "PostalAddress",
        addressLocality: "Kochi",
        addressRegion: "Kerala",
        addressCountry: "IN",
      },
      geo: {
        "@type": "GeoCoordinates",
        latitude: expectedCoords.lat,
        longitude: expectedCoords.lng,
      },
      openingHoursSpecification: {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: [
          "Monday",
          "Tuesday",
          "Wednesday",
          "Thursday",
          "Friday",
          "Saturday",
          "Sunday",
        ],
        opens: "00:00",
        closes: "23:59",
      },
    };

    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
  });
});

describe("buildBreadcrumbSchema", () => {
  it("matches pre-refactor CityPage BreadcrumbList JSON-LD byte-for-byte", () => {
    const canonicalUrl = "https://dukaanmitra.in/solutions/retail-ai-lucknow";
    const actual = buildBreadcrumbSchema(canonicalUrl, [
      { name: "Home", item: "https://dukaanmitra.in/" },
      { name: "Lucknow", item: canonicalUrl },
    ]);

    const expected = {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      "@id": "https://dukaanmitra.in/solutions/retail-ai-lucknow#breadcrumb",
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "Home",
          item: "https://dukaanmitra.in/",
        },
        {
          "@type": "ListItem",
          position: 2,
          name: "Lucknow",
          item: "https://dukaanmitra.in/solutions/retail-ai-lucknow",
        },
      ],
    };

    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
  });

  it("matches pre-refactor StateHubPage BreadcrumbList JSON-LD byte-for-byte", () => {
    const canonicalUrl = "https://dukaanmitra.in/solutions/india/maharashtra";
    const actual = buildBreadcrumbSchema(canonicalUrl, [
      { name: "Home", item: "https://dukaanmitra.in/" },
      { name: "Coverage", item: "https://dukaanmitra.in/coverage" },
      { name: "Maharashtra", item: canonicalUrl },
    ]);

    const expected = {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      "@id": "https://dukaanmitra.in/solutions/india/maharashtra#breadcrumb",
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "Home",
          item: "https://dukaanmitra.in/",
        },
        {
          "@type": "ListItem",
          position: 2,
          name: "Coverage",
          item: "https://dukaanmitra.in/coverage",
        },
        {
          "@type": "ListItem",
          position: 3,
          name: "Maharashtra",
          item: "https://dukaanmitra.in/solutions/india/maharashtra",
        },
      ],
    };

    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
  });

  it("matches pre-refactor GlobalCityPage BreadcrumbList JSON-LD byte-for-byte", () => {
    const canonicalUrl =
      "https://dukaanmitra.in/solutions/india/maharashtra/pune";
    const actual = buildBreadcrumbSchema(canonicalUrl, [
      { name: "Home", item: "https://dukaanmitra.in/" },
      { name: "Coverage", item: "https://dukaanmitra.in/coverage" },
      {
        name: "Maharashtra",
        item: "https://dukaanmitra.in/solutions/india/maharashtra",
      },
      { name: "Pune", item: canonicalUrl },
    ]);

    const expected = {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      "@id":
        "https://dukaanmitra.in/solutions/india/maharashtra/pune#breadcrumb",
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "Home",
          item: "https://dukaanmitra.in/",
        },
        {
          "@type": "ListItem",
          position: 2,
          name: "Coverage",
          item: "https://dukaanmitra.in/coverage",
        },
        {
          "@type": "ListItem",
          position: 3,
          name: "Maharashtra",
          item: "https://dukaanmitra.in/solutions/india/maharashtra",
        },
        {
          "@type": "ListItem",
          position: 4,
          name: "Pune",
          item: "https://dukaanmitra.in/solutions/india/maharashtra/pune",
        },
      ],
    };

    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
  });
});

describe("buildFaqSchema", () => {
  it("matches pre-refactor CityPage FAQPage JSON-LD byte-for-byte", () => {
    const canonicalUrl = "https://dukaanmitra.in/solutions/retail-ai-jaipur";
    const actual = buildFaqSchema(canonicalUrl, [
      {
        question: "Is DukaanMitra billing software available in Jaipur?",
        answer:
          "Yes, DukaanMitra is fully available for all retail & wholesale stores in Jaipur. You can manage all transactions, billing and udhaar directly inside WhatsApp.",
      },
      {
        question:
          "Do I need to buy computer hardware to use DukaanMitra in Jaipur?",
        answer:
          "No computers or laptops are needed! All features run directly on your smartphone inside WhatsApp, making it highly affordable and easy for any shopkeeper in Jaipur.",
      },
      {
        question:
          "Can it send automated payment reminders to buyers in Jaipur?",
        answer:
          "Absolutely. DukaanMitra tracks all pending customer balances (Udhaar) and lets you send automated, friendly WhatsApp payment reminders to recover credit 3x faster.",
      },
    ]);

    const expected = {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "@id": "https://dukaanmitra.in/solutions/retail-ai-jaipur#faq",
      mainEntity: [
        {
          "@type": "Question",
          name: "Is DukaanMitra billing software available in Jaipur?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "Yes, DukaanMitra is fully available for all retail & wholesale stores in Jaipur. You can manage all transactions, billing and udhaar directly inside WhatsApp.",
          },
        },
        {
          "@type": "Question",
          name: "Do I need to buy computer hardware to use DukaanMitra in Jaipur?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "No computers or laptops are needed! All features run directly on your smartphone inside WhatsApp, making it highly affordable and easy for any shopkeeper in Jaipur.",
          },
        },
        {
          "@type": "Question",
          name: "Can it send automated payment reminders to buyers in Jaipur?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "Absolutely. DukaanMitra tracks all pending customer balances (Udhaar) and lets you send automated, friendly WhatsApp payment reminders to recover credit 3x faster.",
          },
        },
      ],
    };

    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
  });

  it("matches pre-refactor GlobalCityPage FAQPage JSON-LD byte-for-byte", () => {
    const canonicalUrl =
      "https://dukaanmitra.in/solutions/india/maharashtra/pune";
    const selectedFaqs = [
      {
        q: "How does DukaanMitra help shops in Pune?",
        a: "DukaanMitra automates WhatsApp billing and udhaar tracking for shops in Pune.",
      },
    ];
    const actual = buildFaqSchema(
      canonicalUrl,
      selectedFaqs.map((faq) => ({ question: faq.q, answer: faq.a })),
    );

    const expected = {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      "@id": "https://dukaanmitra.in/solutions/india/maharashtra/pune#faq",
      mainEntity: [
        {
          "@type": "Question",
          name: "How does DukaanMitra help shops in Pune?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "DukaanMitra automates WhatsApp billing and udhaar tracking for shops in Pune.",
          },
        },
      ],
    };

    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
  });
});
