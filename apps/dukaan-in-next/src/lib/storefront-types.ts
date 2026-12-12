export interface PublicStoreProfile {
  id: string;
  name: string;
  address: string;
  type: string;
  currency: string;
  verified: boolean;
  upiId: string | null;
}

export interface PublicCatalogProduct {
  id: string;
  sku: string;
  name: string;
  category: string;
  unit: string;
  packSize: number;
  sellPrice: number;
  taxRate: number;
  currentStock: number;
  inStock: boolean;
  imageUrl: string | null;
  isService: boolean;
}

export interface StorefrontCatalogResponse {
  success: boolean;
  store: PublicStoreProfile;
  categories: string[];
  products: PublicCatalogProduct[];
  source?: 'core-engine' | 'demo-fallback';
}

export interface KhataLedgerItem {
  productId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface KhataLedgerEntry {
  id: string;
  date: string;
  amount: number;
  mode: string;
  source: string;
  items: KhataLedgerItem[];
}

export interface ShopperKhataResponse {
  success: boolean;
  store: {
    id: string;
    name: string;
    address: string;
    upiId: string | null;
  };
  shopper: {
    phone: string;
    name: string | null;
  };
  pendingBalance: number;
  totalOrders: number;
  entries: KhataLedgerEntry[];
  settlementUpiUri: string | null;
}
