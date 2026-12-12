import { z } from 'zod';

// ─── Five-Tier RBAC Roles ────────────────────────────────────────────────────

export const CANONICAL_ROLES = [
  'SUPER_ADMIN',
  'STORE_OWNER',
  'STORE_MANAGER',
  'STAFF',
  'VIEWER',
] as const;

export type CanonicalRole = (typeof CANONICAL_ROLES)[number];

export const ROLE_PRIORITY: Record<CanonicalRole, number> = {
  VIEWER: 1,
  STAFF: 2,
  STORE_MANAGER: 3,
  STORE_OWNER: 4,
  SUPER_ADMIN: 5,
};

const LEGACY_ROLE_MAP: Record<string, CanonicalRole> = {
  super_admin: 'SUPER_ADMIN',
  superadmin: 'SUPER_ADMIN',
  admin: 'SUPER_ADMIN',
  store_owner: 'STORE_OWNER',
  owner: 'STORE_OWNER',
  merchant: 'STORE_OWNER',
  store_manager: 'STORE_MANAGER',
  manager: 'STORE_MANAGER',
  staff: 'STAFF',
  cashier: 'STAFF',
  viewer: 'VIEWER',
};

export function normalizeRole(role?: string | null): CanonicalRole | null {
  if (!role) return null;
  const key = role.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return LEGACY_ROLE_MAP[key] ?? null;
}

// ─── Canonical Validation Schemas ────────────────────────────────────────────

export const PhoneSchema = z
  .string()
  .trim()
  .min(7, 'Phone number must be at least 7 characters')
  .max(24, 'Phone number must be at most 24 characters');

export const CreateStoreSchema = z.object({
  name: z.string().trim().min(1, 'Store name is required').max(160),
  phone: PhoneSchema,
  ownerId: z.string().trim().min(1).max(128).optional(),
  type: z.string().trim().min(1).max(64).default('retail'),
  address: z.string().trim().max(500).optional(),
  gstin: z.string().trim().max(32).optional(),
  currency: z.string().trim().min(3).max(8).default('INR'),
  settings: z.record(z.any()).optional(),
  templateKey: z.string().trim().min(1).max(64).optional(),
}).strict();

export const UpdateStoreSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  phone: PhoneSchema.optional(),
  type: z.string().trim().min(1).max(64).optional(),
  address: z.string().trim().max(500).nullable().optional(),
  gstin: z.string().trim().max(32).nullable().optional(),
  currency: z.string().trim().min(3).max(8).optional(),
  settings: z.record(z.any()).nullable().optional(),
}).strict();

export const CreateCustomerSchema = z.object({
  phone: PhoneSchema,
  name: z.string().trim().min(1, 'Customer name is required').max(160),
  balance: z.number().finite().default(0),
  status: z.enum(['new', 'active', 'regular', 'vip', 'churned']).default('active'),
  preferredMode: z.string().trim().max(32).optional(),
  metadata: z.record(z.any()).optional(),
}).strict();

export const UpdateCustomerSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  phone: PhoneSchema.optional(),
  status: z.enum(['new', 'active', 'regular', 'vip', 'churned']).optional(),
  preferredMode: z.string().trim().max(32).nullable().optional(),
  metadata: z.record(z.any()).nullable().optional(),
}).strict();

export const LedgerLineItemSchema = z.object({
  productId: z.string().trim().min(1).optional(),
  sku: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1).optional(),
  quantity: z.number().finite().positive('Item quantity must be positive'),
  unitPrice: z.number().finite().nonnegative('Unit price must be non-negative').optional(),
}).refine((item) => Boolean(item.productId || item.sku), {
  message: 'Each line item must specify productId or sku',
});

export const LedgerTransactionTypeSchema = z.enum(['SALE', 'UDHAAR', 'PAYMENT', 'REFUND']);

export const CreateLedgerEntrySchema = z.object({
  type: LedgerTransactionTypeSchema.default('SALE'),
  amount: z.number().finite().positive('Amount must be greater than zero'),
  mode: z.string().trim().min(1).max(32).default('CASH'),
  source: z.string().trim().min(1).max(32).default('APP'),
  customerId: z.string().trim().min(1).optional(),
  customerPhone: PhoneSchema.optional(),
  customerName: z.string().trim().min(1).max(160).optional(),
  note: z.string().trim().max(1000).optional(),
  confidence: z.number().min(0).max(1).optional(),
  eventId: z.string().trim().min(1).optional(),
  items: z.array(LedgerLineItemSchema).optional(),
  metadata: z.record(z.any()).optional(),
}).strict();

export const CreatePaymentSchema = z.object({
  amount: z.number().finite().positive('Payment amount must be greater than zero'),
  mode: z.string().trim().min(1).max(32).default('CASH'),
  source: z.string().trim().min(1).max(32).default('APP'),
  customerId: z.string().trim().min(1).optional(),
  customerPhone: PhoneSchema.optional(),
  customerName: z.string().trim().min(1).max(160).optional(),
  note: z.string().trim().max(1000).optional(),
  metadata: z.record(z.any()).optional(),
}).strict().refine((data) => Boolean(data.customerId || data.customerPhone), {
  message: 'Payment requires customerId or customerPhone',
});

export const CreateProductSchema = z.object({
  sku: z.string().trim().min(1).max(128).optional(),
  name: z.string().trim().min(1, 'Product name is required').max(160),
  hsn: z.string().trim().max(32).optional(),
  category: z.string().trim().max(100).optional(),
  unit: z.string().trim().min(1).max(32).default('pcs'),
  packSize: z.number().finite().positive().default(1),
  costPrice: z.number().finite().nonnegative().default(0),
  sellPrice: z.number().finite().nonnegative().default(0),
  taxRate: z.number().finite().min(0).max(100).default(0),
  openingStock: z.number().finite().nonnegative().default(0),
  lowStockAlert: z.number().finite().nonnegative().default(5),
  barcode: z.string().trim().max(128).optional(),
  imageUrl: z.string().trim().url().optional(),
  isService: z.boolean().default(false),
  source: z.string().trim().min(1).max(32).default('MANUAL'),
  metadata: z.record(z.any()).optional(),
}).strict();

// Note: currentStock is intentionally excluded — stock must be mutated via stock-movements to preserve audit trail.
export const UpdateProductSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  hsn: z.string().trim().max(32).nullable().optional(),
  category: z.string().trim().max(100).nullable().optional(),
  unit: z.string().trim().min(1).max(32).optional(),
  packSize: z.number().finite().positive().optional(),
  costPrice: z.number().finite().nonnegative().optional(),
  sellPrice: z.number().finite().nonnegative().optional(),
  taxRate: z.number().finite().min(0).max(100).optional(),
  lowStockAlert: z.number().finite().nonnegative().optional(),
  barcode: z.string().trim().max(128).nullable().optional(),
  imageUrl: z.string().trim().url().nullable().optional(),
  isService: z.boolean().optional(),
  metadata: z.record(z.any()).nullable().optional(),
}).strict();

export const StockMovementTypeSchema = z.enum([
  'PURCHASE_IN',
  'SALE_OUT',
  'ADJUSTMENT',
  'RETURN',
  'OPENING',
]);

export const CreateStockMovementSchema = z.object({
  productId: z.string().trim().min(1).optional(),
  sku: z.string().trim().min(1).optional(),
  type: StockMovementTypeSchema.default('ADJUSTMENT'),
  quantity: z.number().finite().refine((v) => v !== 0, 'Quantity delta must be non-zero'),
  source: z.string().trim().min(1).max(32).default('APP'),
  refType: z.string().trim().max(32).optional(),
  refId: z.string().trim().max(128).optional(),
  note: z.string().trim().max(1000).optional(),
}).strict().refine((data) => Boolean(data.productId || data.sku), {
  message: 'Stock movement requires productId or sku',
});

export const CreateKnowledgeDocSchema = z.object({
  kind: z.enum(['policy', 'price_note', 'customer_pref', 'supplier', 'faq', 'transcript', 'recipe', 'other']).default('other'),
  title: z.string().trim().min(1, 'Title is required').max(160),
  content: z.string().trim().min(1, 'Content is required').max(10000),
  tags: z.array(z.string().trim().min(1).max(64)).default([]),
  source: z.enum(['MANUAL', 'VOICE', 'OCR', 'CHAT', 'IMPORT']).default('MANUAL'),
}).strict();
