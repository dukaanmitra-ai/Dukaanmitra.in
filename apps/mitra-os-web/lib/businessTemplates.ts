export interface StarterSku {
  sku: string;
  name: string;
  category: string;
  unit: string;
  sellPrice: number;
  openingStock: number;
  lowStockAlert: number;
}

export interface BusinessTemplateOption {
  key: string;
  name: string;
  shortLabel: string;
  icon: string;
  description: string;
  skus: StarterSku[];
}

export const BUSINESS_TEMPLATE_OPTIONS: BusinessTemplateOption[] = [
  {
    key: "kirana",
    name: "Kirana / General Store",
    shortLabel: "Kirana Store",
    icon: "🛒",
    description: "Daily groceries, staples, snacks, dairy & household items.",
    skus: [
      { sku: "atta-1kg", name: "Atta (Wheat Flour) 1kg", category: "Staples", unit: "packet", sellPrice: 45, openingStock: 40, lowStockAlert: 10 },
      { sku: "rice-5kg", name: "Sona Masoori Rice 5kg", category: "Staples", unit: "packet", sellPrice: 300, openingStock: 20, lowStockAlert: 5 },
      { sku: "dal-tur-1kg", name: "Toor Dal 1kg", category: "Staples", unit: "kg", sellPrice: 155, openingStock: 25, lowStockAlert: 8 },
      { sku: "oil-sun-1l", name: "Sunflower Oil 1L", category: "Oils", unit: "litre", sellPrice: 155, openingStock: 24, lowStockAlert: 6 },
      { sku: "sugar-1kg", name: "Sugar 1kg", category: "Staples", unit: "kg", sellPrice: 50, openingStock: 30, lowStockAlert: 10 },
      { sku: "salt-1kg", name: "Iodised Salt 1kg", category: "Staples", unit: "packet", sellPrice: 28, openingStock: 30, lowStockAlert: 10 },
      { sku: "milk-500ml", name: "Toned Milk 500ml", category: "Dairy", unit: "pcs", sellPrice: 30, openingStock: 40, lowStockAlert: 15 },
      { sku: "tea-250g", name: "Tea 250g", category: "Beverages", unit: "packet", sellPrice: 140, openingStock: 15, lowStockAlert: 5 },
    ],
  },
  {
    key: "pharmacy",
    name: "Medical Store / Pharmacy",
    shortLabel: "Pharmacy",
    icon: "💊",
    description: "OTC medicines, wellness, first-aid & healthcare essentials.",
    skus: [
      { sku: "paracet-500", name: "Paracetamol 500mg (strip)", category: "OTC", unit: "packet", sellPrice: 30, openingStock: 60, lowStockAlert: 20 },
      { sku: "cetirizine", name: "Cetirizine 10mg (strip)", category: "OTC", unit: "packet", sellPrice: 35, openingStock: 40, lowStockAlert: 15 },
      { sku: "ors-pkt", name: "ORS Sachet", category: "Wellness", unit: "packet", sellPrice: 25, openingStock: 50, lowStockAlert: 15 },
      { sku: "dettol-100", name: "Antiseptic Liquid 100ml", category: "First Aid", unit: "pcs", sellPrice: 95, openingStock: 25, lowStockAlert: 8 },
      { sku: "bandage-roll", name: "Adhesive Bandage Roll", category: "First Aid", unit: "pcs", sellPrice: 55, openingStock: 30, lowStockAlert: 10 },
    ],
  },
  {
    key: "restaurant",
    name: "Restaurant / Cafe / Dhaba",
    shortLabel: "Restaurant / Cafe",
    icon: "🍛",
    description: "Menu items, beverages, kitchen stock & table billing.",
    skus: [
      { sku: "men-thali-veg", name: "Veg Thali", category: "Menu", unit: "pcs", sellPrice: 150, openingStock: 0, lowStockAlert: 0 },
      { sku: "men-chai", name: "Masala Chai", category: "Beverages", unit: "pcs", sellPrice: 20, openingStock: 0, lowStockAlert: 0 },
      { sku: "ing-atta-10kg", name: "Atta 10kg (kitchen)", category: "Kitchen Stock", unit: "packet", sellPrice: 0, openingStock: 10, lowStockAlert: 3 },
      { sku: "ing-oil-5l", name: "Cooking Oil 5L (kitchen)", category: "Kitchen Stock", unit: "litre", sellPrice: 0, openingStock: 8, lowStockAlert: 2 },
    ],
  },
  {
    key: "salon",
    name: "Beauty Salon / Parlour",
    shortLabel: "Salon / Parlour",
    icon: "✂️",
    description: "Hair, skin & grooming services with retail products.",
    skus: [
      { sku: "svc-haircut", name: "Haircut", category: "Hair", unit: "service", sellPrice: 200, openingStock: 0, lowStockAlert: 0 },
      { sku: "svc-facial", name: "Basic Facial", category: "Skin", unit: "service", sellPrice: 800, openingStock: 0, lowStockAlert: 0 },
      { sku: "shampoo-200", name: "Shampoo 200ml", category: "Products", unit: "pcs", sellPrice: 140, openingStock: 20, lowStockAlert: 6 },
      { sku: "hair-oil-100", name: "Hair Oil 100ml", category: "Products", unit: "pcs", sellPrice: 95, openingStock: 20, lowStockAlert: 6 },
    ],
  },
  {
    key: "mobile-shop",
    name: "Mobile & Accessories Shop",
    shortLabel: "Mobile Shop",
    icon: "📱",
    description: "Chargers, covers, tempered glass, repairs & recharge.",
    skus: [
      { sku: "acc-charger-20w", name: "20W Fast Charger", category: "Accessories", unit: "pcs", sellPrice: 599, openingStock: 30, lowStockAlert: 8 },
      { sku: "acc-cover-univ", name: "Universal Phone Cover", category: "Accessories", unit: "pcs", sellPrice: 199, openingStock: 80, lowStockAlert: 20 },
      { sku: "acc-glass-9h", name: "Tempered Glass 9H", category: "Accessories", unit: "pcs", sellPrice: 149, openingStock: 80, lowStockAlert: 20 },
      { sku: "svc-repair-screen", name: "Screen Replacement", category: "Services", unit: "service", sellPrice: 2200, openingStock: 0, lowStockAlert: 0 },
    ],
  },
  {
    key: "hardware-paint",
    name: "Hardware / Paint Store",
    shortLabel: "Hardware & Paint",
    icon: "🛠️",
    description: "Building materials, tools, paints & electricals.",
    skus: [
      { sku: "pt-emulsion-10l", name: "Emulsion Paint 10L", category: "Paints", unit: "pcs", sellPrice: 1900, openingStock: 10, lowStockAlert: 3 },
      { sku: "hd-cement-50kg", name: "Cement Bag 50kg", category: "Building", unit: "packet", sellPrice: 380, openingStock: 40, lowStockAlert: 10 },
      { sku: "tl-hammer", name: "Hammer", category: "Tools", unit: "pcs", sellPrice: 200, openingStock: 15, lowStockAlert: 5 },
    ],
  },
  {
    key: "sweet-shop",
    name: "Sweet Shop / Halwai",
    shortLabel: "Sweet Shop",
    icon: "🍬",
    description: "Mithai, namkeen, snacks & festive gift boxes.",
    skus: [
      { sku: "sw-gulab-500g", name: "Gulab Jamun 500g", category: "Sweets", unit: "packet", sellPrice: 210, openingStock: 30, lowStockAlert: 10 },
      { sku: "sw-kaju-katli", name: "Kaju Katli 250g", category: "Sweets", unit: "packet", sellPrice: 480, openingStock: 20, lowStockAlert: 8 },
      { sku: "nk-mixture-500g", name: "Namkeen Mixture 500g", category: "Namkeen", unit: "packet", sellPrice: 150, openingStock: 30, lowStockAlert: 10 },
    ],
  },
  {
    key: "tailor-boutique",
    name: "Tailor / Boutique",
    shortLabel: "Tailor / Boutique",
    icon: "🧵",
    description: "Stitching services, fabrics, threads & accessories.",
    skus: [
      { sku: "svc-kurti-stitch", name: "Kurti Stitching", category: "Services", unit: "service", sellPrice: 350, openingStock: 0, lowStockAlert: 0 },
      { sku: "fab-cotton-m", name: "Cotton Fabric (per mtr)", category: "Fabrics", unit: "pcs", sellPrice: 200, openingStock: 50, lowStockAlert: 15 },
      { sku: "acc-thread", name: "Thread Spool", category: "Accessories", unit: "pcs", sellPrice: 30, openingStock: 60, lowStockAlert: 20 },
    ],
  },
];

export function getBusinessTemplateOption(key: string): BusinessTemplateOption | undefined {
  return BUSINESS_TEMPLATE_OPTIONS.find((t) => t.key === key);
}
