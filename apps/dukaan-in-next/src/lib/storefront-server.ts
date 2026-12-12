import crypto from 'crypto';
import { z } from 'zod';
import type { PublicCatalogProduct, PublicStoreProfile, KhataLedgerEntry } from './storefront-types';

export const CORE_ENGINE_BASE_URL =
  process.env.CORE_ENGINE_URL || process.env.NEXT_PUBLIC_CORE_ENGINE_URL || 'http://127.0.0.1:3000';

export const IndianPhoneSchema = z
  .string()
  .trim()
  .transform((val) => {
    const digits = val.replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
    if (digits.length === 10) return `+91${digits}`;
    return val;
  })
  .refine((val) => /^\+91[6-9]\d{9}$/.test(val), {
    message: 'Enter a valid 10-digit Indian mobile number',
  });

export const StorefrontSessionSchema = z.object({
  phone: IndianPhoneSchema,
  otp: z.string().trim().regex(/^\d{4,6}$/, 'OTP must be 4 to 6 digits'),
});

export const ConsumerOrderRequestSchema = z.object({
  shopId: z.string().trim().min(1),
  customerPhone: IndianPhoneSchema,
  customerName: z.string().trim().min(1).max(120).optional(),
  paymentMode: z.enum(['UPI', 'KHATA']),
  items: z
    .array(
      z.object({
        productId: z.string().trim().min(1),
        quantity: z.number().int().positive().max(500),
      })
    )
    .min(1)
    .max(100),
  note: z.string().trim().max(240).optional(),
});

interface DemoStoreState {
  store: PublicStoreProfile;
  products: PublicCatalogProduct[];
  khataByPhone: Record<string, KhataLedgerEntry[]>;
}

const DEMO_STORES: Record<string, DemoStoreState> = {
  'sharma-kirana-demo': {
    store: {
      id: 'sharma-kirana-demo',
      name: 'Sharma Kirana & General Store',
      address: 'Sector 14, Gurugram',
      type: 'retail',
      currency: 'INR',
      verified: true,
      upiId: 'sharmakirana@upi',
    },
    products: [
      {
        id: 'atta-5kg',
        sku: 'ATTA-5KG',
        name: 'Aashirvaad Shudh Chakki Atta 5kg',
        category: 'Atta & Grains',
        unit: 'pack',
        packSize: 5,
        sellPrice: 245,
        taxRate: 0,
        currentStock: 18,
        inStock: true,
        imageUrl: null,
        isService: false,
      },
      {
        id: 'milk-1l',
        sku: 'MILK-1L',
        name: 'Amul Taaza Toned Milk 1L',
        category: 'Dairy',
        unit: 'litre',
        packSize: 1,
        sellPrice: 56,
        taxRate: 0,
        currentStock: 24,
        inStock: true,
        imageUrl: null,
        isService: false,
      },
      {
        id: 'toor-dal-1kg',
        sku: 'DAL-1KG',
        name: 'Tata Sampann Toor Dal 1kg',
        category: 'Atta & Grains',
        unit: 'kg',
        packSize: 1,
        sellPrice: 178,
        taxRate: 0,
        currentStock: 12,
        inStock: true,
        imageUrl: null,
        isService: false,
      },
      {
        id: 'fortune-oil-1l',
        sku: 'OIL-1L',
        name: 'Fortune Sunlite Refined Oil 1L',
        category: 'Atta & Grains',
        unit: 'litre',
        packSize: 1,
        sellPrice: 142,
        taxRate: 5,
        currentStock: 9,
        inStock: true,
        imageUrl: null,
        isService: false,
      },
      {
        id: 'tata-tea-500g',
        sku: 'TEA-500G',
        name: 'Tata Tea Gold 500g',
        category: 'Beverages',
        unit: 'pack',
        packSize: 500,
        sellPrice: 295,
        taxRate: 5,
        currentStock: 15,
        inStock: true,
        imageUrl: null,
        isService: false,
      },
      {
        id: 'parleg-1kg',
        sku: 'PARLEG-1KG',
        name: 'Parle-G Gold Biscuits 1kg',
        category: 'Beverages',
        unit: 'pack',
        packSize: 1,
        sellPrice: 110,
        taxRate: 18,
        currentStock: 30,
        inStock: true,
        imageUrl: null,
        isService: false,
      },
      {
        id: 'everest-haldi-200g',
        sku: 'HALDI-200G',
        name: 'Everest Turmeric Powder 200g',
        category: 'Spices',
        unit: 'pack',
        packSize: 200,
        sellPrice: 68,
        taxRate: 5,
        currentStock: 14,
        inStock: true,
        imageUrl: null,
        isService: false,
      },
      {
        id: 'amul-butter-100g',
        sku: 'BUTTER-100G',
        name: 'Amul Pasteurised Butter 100g',
        category: 'Dairy',
        unit: 'pack',
        packSize: 100,
        sellPrice: 60,
        taxRate: 12,
        currentStock: 0,
        inStock: false,
        imageUrl: null,
        isService: false,
      },
    ],
    khataByPhone: {
      '+919876543210': [
        {
          id: 'ord_khata_101',
          date: new Date(Date.now() - 86400000 * 2).toISOString(),
          amount: 883,
          mode: 'KHATA',
          source: 'STOREFRONT',
          items: [
            { productId: 'atta-5kg', name: 'Aashirvaad Shudh Chakki Atta 5kg', quantity: 2, unitPrice: 245, lineTotal: 490 },
            { productId: 'tata-tea-500g', name: 'Tata Tea Gold 500g', quantity: 1, unitPrice: 295, lineTotal: 295 },
            { productId: 'milk-1l', name: 'Amul Taaza Toned Milk 1L', quantity: 1, unitPrice: 56, lineTotal: 56 },
          ],
        },
        {
          id: 'ord_khata_102',
          date: new Date(Date.now() - 86400000).toISOString(),
          amount: 357,
          mode: 'KHATA',
          source: 'STOREFRONT',
          items: [
            { productId: 'atta-5kg', name: 'Aashirvaad Shudh Chakki Atta 5kg', quantity: 1, unitPrice: 245, lineTotal: 245 },
            { productId: 'milk-1l', name: 'Amul Taaza Toned Milk 1L', quantity: 2, unitPrice: 56, lineTotal: 112 },
          ],
        },
      ],
    },
  },
  'gupta-mart-delhi': {
    store: {
      id: 'gupta-mart-delhi',
      name: 'Gupta Supermart & Kirana',
      address: 'Lajpat Nagar II, New Delhi',
      type: 'retail',
      currency: 'INR',
      verified: true,
      upiId: 'guptamart@upi',
    },
    products: [
      {
        id: 'basmati-5kg',
        sku: 'RICE-5KG',
        name: 'India Gate Basmati Rice 5kg',
        category: 'Atta & Grains',
        unit: 'pack',
        packSize: 5,
        sellPrice: 540,
        taxRate: 5,
        currentStock: 11,
        inStock: true,
        imageUrl: null,
        isService: false,
      },
      {
        id: 'amul-gold-1l',
        sku: 'AMULG-1L',
        name: 'Amul Gold Full Cream Milk 1L',
        category: 'Dairy',
        unit: 'litre',
        packSize: 1,
        sellPrice: 68,
        taxRate: 0,
        currentStock: 20,
        inStock: true,
        imageUrl: null,
        isService: false,
      },
      {
        id: 'mdh-garam-100g',
        sku: 'MDH-100G',
        name: 'MDH Garam Masala 100g',
        category: 'Spices',
        unit: 'pack',
        packSize: 100,
        sellPrice: 92,
        taxRate: 5,
        currentStock: 16,
        inStock: true,
        imageUrl: null,
        isService: false,
      },
    ],
    khataByPhone: {},
  },
};

export function listFeaturedStores(): PublicStoreProfile[] {
  return Object.values(DEMO_STORES).map((entry) => entry.store);
}

export function getDemoStore(shopId: string): DemoStoreState | null {
  return DEMO_STORES[shopId] ?? null;
}

export function buildUpiPaymentUri(params: {
  upiId: string;
  payeeName: string;
  amount: number;
  note: string;
  ref?: string;
}): string {
  const q = new URLSearchParams({
    pa: params.upiId,
    pn: params.payeeName,
    am: params.amount.toFixed(2),
    cu: 'INR',
    tn: params.note,
  });
  if (params.ref) q.set('tr', params.ref);
  return `upi://pay?${q.toString()}`;
}

function getSecret(): string {
  return process.env.CONSUMER_TOKEN_SECRET || process.env.JWT_SECRET || 'dukaanmitra-consumer-session-secret';
}

export function signFallbackConsumerToken(storeId: string, phone: string): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const claims = {
    role: 'CONSUMER' as const,
    storeId,
    phone,
    iat: nowSec,
    exp: nowSec + 60 * 60 * 24,
  };
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSecret()).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyFallbackConsumerToken(authHeader: string | null): {
  status: 200;
  claims: { role: 'CONSUMER'; storeId: string; phone: string };
} | { status: 401 | 403; error: string } {
  if (!authHeader) return { status: 401, error: 'Authentication required' };
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return { status: 401, error: 'Authentication required' };

  const parts = match[1].trim().split('.');
  if (parts.length !== 2) return { status: 401, error: 'Malformed token' };
  const [payloadB64, providedSig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSecret()).update(payloadB64).digest('base64url');
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { status: 401, error: 'Invalid authentication token' };
  }

  try {
    const claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!claims || claims.exp <= Math.floor(Date.now() / 1000)) {
      return { status: 401, error: 'Session expired' };
    }
    if (claims.role !== 'CONSUMER' || !claims.storeId || !claims.phone) {
      return { status: 403, error: 'Forbidden' };
    }
    return { status: 200, claims };
  } catch {
    return { status: 401, error: 'Invalid token payload' };
  }
}
