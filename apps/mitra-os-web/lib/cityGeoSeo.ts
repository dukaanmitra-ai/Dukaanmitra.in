export interface CityCoords {
  lat: number;
  lng: number;
}

export interface LocalBusinessSchemaParams {
  canonicalUrl: string;
  cityName: string;
  addressRegion: string;
  description: string;
  coords: CityCoords;
}

export interface BreadcrumbItem {
  name: string;
  item: string;
}

export interface FaqItem {
  question: string;
  answer: string;
}

const knownCoords: Record<string, CityCoords> = {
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

export function resolveCityCoords(cityName: string): CityCoords {
  const normalized = cityName.toLowerCase().trim();
  if (Object.prototype.hasOwnProperty.call(knownCoords, normalized)) {
    return knownCoords[normalized];
  }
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

export function buildLocalBusinessSchema({
  canonicalUrl,
  cityName,
  addressRegion,
  description,
  coords,
}: LocalBusinessSchemaParams) {
  return {
    "@context": "https://schema.org",
    "@type": "LocalBusiness",
    "@id": `${canonicalUrl}#local-business`,
    name: `DukaanMitra AI Retail & CRM - ${cityName}`,
    image: "https://dukaanmitra.in/assets/logo.svg",
    description,
    telephone: "+919876543210",
    url: canonicalUrl,
    priceRange: "₹₹",
    address: {
      "@type": "PostalAddress",
      addressLocality: cityName,
      addressRegion,
      addressCountry: "IN",
    },
    geo: {
      "@type": "GeoCoordinates",
      latitude: coords.lat,
      longitude: coords.lng,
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
}

export function buildBreadcrumbSchema(
  canonicalUrl: string,
  items: readonly BreadcrumbItem[],
) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "@id": `${canonicalUrl}#breadcrumb`,
    itemListElement: items.map((entry, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: entry.name,
      item: entry.item,
    })),
  };
}

export function buildFaqSchema(
  canonicalUrl: string,
  faqs: readonly FaqItem[],
) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "@id": `${canonicalUrl}#faq`,
    mainEntity: faqs.map((faq) => ({
      "@type": "Question",
      name: faq.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: faq.answer,
      },
    })),
  };
}
