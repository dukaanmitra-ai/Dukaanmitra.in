import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';

/**
 * ConsumerStorefrontService — strict role-scoped consumer commerce & Khata ledger.
 *
 * Guardrails:
 *  - Public catalog endpoints NEVER expose merchant costPrice, openingStock,
 *    lowStockAlert, supplier margins, or internal merchant metadata.
 *  - All checkout & phone auth payloads are strictly validated with Zod.
 *  - Out-of-stock or excess quantities are rejected with 409 Conflict.
 *  - Consumer Khata ledger queries require a valid HMAC-signed shopper token
 *    scoped to both (storeId, phone); unauthenticated -> 401, cross-shop -> 403.
 */

export const IndianPhoneSchema = z
  .string()
  .trim()
  .transform((val) => {
    const digits = val.replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) {
      return `+${digits}`;
    }
    if (digits.length === 10) {
      return `+91${digits}`;
    }
    return val;
  })
  .refine((val) => /^\+91[6-9]\d{9}$/.test(val), {
    message: 'Enter a valid 10-digit Indian mobile number',
  });

export const ConsumerSessionRequestSchema = z.object({
  phone: IndianPhoneSchema,
  otp: z
    .string()
    .trim()
    .regex(/^\d{4,6}$/, 'OTP must be a 4 to 6 digit code'),
});

export const ConsumerOrderItemSchema = z.object({
  productId: z.string().trim().min(1, 'productId is required'),
  quantity: z
    .number()
    .int('Quantity must be a whole number')
    .positive('Quantity must be at least 1')
    .max(500, 'Maximum 500 units per item'),
});

export const ConsumerOrderSchema = z.object({
  customerPhone: IndianPhoneSchema,
  customerName: z.string().trim().min(1).max(120).optional(),
  paymentMode: z.enum(['UPI', 'KHATA']),
  items: z
    .array(ConsumerOrderItemSchema)
    .min(1, 'Cart must contain at least one item')
    .max(100, 'Cart cannot exceed 100 distinct items'),
  note: z.string().trim().max(240).optional(),
});

export type ConsumerOrderInput = z.infer<typeof ConsumerOrderSchema>;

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

export interface ConsumerSessionClaims {
  role: 'CONSUMER';
  storeId: string;
  phone: string;
  iat: number;
  exp: number;
}

export class StorefrontHttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'StorefrontHttpError';
  }
}

const TOKEN_TTL_SECONDS = 60 * 60 * 24; // 24 hours

function getSigningSecret(): string {
  return process.env.CONSUMER_TOKEN_SECRET || process.env.JWT_SECRET || 'dukaanmitra-consumer-session-secret';
}

export function signConsumerToken(storeId: string, phone: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const claims: ConsumerSessionClaims = {
    role: 'CONSUMER',
    storeId,
    phone,
    iat: nowSec,
    exp: nowSec + TOKEN_TTL_SECONDS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyConsumerToken(token: string | undefined | null): ConsumerSessionClaims {
  if (!token || typeof token !== 'string') {
    throw new StorefrontHttpError(401, 'Authentication required');
  }
  const parts = token.split('.');
  if (parts.length !== 2) {
    throw new StorefrontHttpError(401, 'Malformed authentication token');
  }
  const [payloadB64, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payloadB64)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    throw new StorefrontHttpError(401, 'Invalid authentication token');
  }

  let claims: ConsumerSessionClaims;
  try {
    claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    throw new StorefrontHttpError(401, 'Invalid token payload');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!claims || typeof claims.exp !== 'number' || claims.exp <= nowSec) {
    throw new StorefrontHttpError(401, 'Session expired. Please verify your phone again.');
  }

  if (claims.role !== 'CONSUMER' || !claims.storeId || !claims.phone) {
    throw new StorefrontHttpError(403, 'Forbidden: invalid consumer session scope');
  }

  return claims;
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function buildUpiUri(params: {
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
  if (params.ref) {
    q.set('tr', params.ref);
  }
  return `upi://pay?${q.toString()}`;
}

export class ConsumerStorefrontService {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Public catalog — strictly allowlisted consumer fields.
   * Never exposes costPrice, openingStock, lowStockAlert, or merchant phone/margins.
   */
  async getPublicCatalog(storeId: string): Promise<{
    store: PublicStoreProfile;
    categories: string[];
    products: PublicCatalogProduct[];
  }> {
    const store = await this.prisma.store.findUnique({
      where: { id: storeId },
    });

    if (!store) {
      throw new StorefrontHttpError(404, 'Store not found');
    }

    const rawProducts = await this.prisma.product.findMany({
      where: { storeId, isActive: true },
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
    });

    const settings = (store.settings && typeof store.settings === 'object' ? store.settings : {}) as Record<
      string,
      unknown
    >;
    const upiId = typeof settings.upiId === 'string' && settings.upiId.trim() ? settings.upiId.trim() : null;

    const products: PublicCatalogProduct[] = rawProducts.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      category: p.category || 'General',
      unit: p.unit,
      packSize: p.packSize,
      sellPrice: p.sellPrice,
      taxRate: p.taxRate,
      currentStock: Math.max(0, p.currentStock),
      inStock: p.isService || p.currentStock > 0,
      imageUrl: p.imageUrl ?? null,
      isService: p.isService,
    }));

    const categories = Array.from(new Set(products.map((p) => p.category))).sort();

    return {
      store: {
        id: store.id,
        name: store.name,
        address: store.address || 'Verified Neighborhood Kirana',
        type: store.type,
        currency: store.currency || 'INR',
        verified: true,
        upiId,
      },
      categories,
      products,
    };
  }

  /**
   * Issues a consumer session token scoped to (storeId, phone).
   */
  async createConsumerSession(storeId: string, rawBody: unknown): Promise<{
    token: string;
    storeId: string;
    phone: string;
    expiresIn: number;
  }> {
    const parsed = ConsumerSessionRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new StorefrontHttpError(400, 'Invalid phone authentication payload', parsed.error.flatten());
    }

    const store = await this.prisma.store.findUnique({ where: { id: storeId } });
    if (!store) {
      throw new StorefrontHttpError(404, 'Store not found');
    }

    const token = signConsumerToken(storeId, parsed.data.phone);
    return {
      token,
      storeId,
      phone: parsed.data.phone,
      expiresIn: TOKEN_TTL_SECONDS,
    };
  }

  /**
   * Validates cart items against live stock, creates Sale + SaleItems,
   * decrements Product.currentStock, and records linked StockMovements.
   */
  async createConsumerOrder(storeId: string, rawBody: unknown) {
    const parsed = ConsumerOrderSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new StorefrontHttpError(400, 'Invalid order payload', parsed.error.flatten());
    }

    const { customerPhone, customerName, paymentMode, items, note } = parsed.data;

    const store = await this.prisma.store.findUnique({ where: { id: storeId } });
    if (!store) {
      throw new StorefrontHttpError(404, 'Store not found');
    }

    // Merge duplicate productIds in cart to prevent split-quantity stock bypass
    const qtyByProductId = new Map<string, number>();
    for (const item of items) {
      qtyByProductId.set(item.productId, (qtyByProductId.get(item.productId) ?? 0) + item.quantity);
    }

    const productIds = Array.from(qtyByProductId.keys());
    const dbProducts = await this.prisma.product.findMany({
      where: {
        storeId,
        isActive: true,
        id: { in: productIds },
      },
    });

    const productMap = new Map(dbProducts.map((p) => [p.id, p]));
    const stockErrors: Array<{ productId: string; name?: string; requested: number; available: number }> = [];

    for (const [productId, requestedQty] of qtyByProductId.entries()) {
      const product = productMap.get(productId);
      if (!product) {
        throw new StorefrontHttpError(404, `Product ${productId} is not available in this store`);
      }
      if (!product.isService && product.currentStock < requestedQty) {
        stockErrors.push({
          productId: product.id,
          name: product.name,
          requested: requestedQty,
          available: Math.max(0, product.currentStock),
        });
      }
    }

    if (stockErrors.length > 0) {
      throw new StorefrontHttpError(
        409,
        'One or more items exceed available stock',
        { outOfStockItems: stockErrors }
      );
    }

    // Server-side deterministic total calculation
    let totalAmount = 0;
    const preparedItems = productIds.map((productId) => {
      const product = productMap.get(productId)!;
      const quantity = qtyByProductId.get(productId)!;
      const lineTotal = Number((product.sellPrice * quantity).toFixed(2));
      totalAmount = Number((totalAmount + lineTotal).toFixed(2));
      return {
        product,
        quantity,
        unitPrice: product.sellPrice,
        lineTotal,
      };
    });

    // Upsert customer
    let customer = await this.prisma.customer.findUnique({ where: { phone: customerPhone } });
    if (!customer) {
      customer = await this.prisma.customer.create({
        data: {
          phone: customerPhone,
          name: customerName || null,
          totalSales: 0,
          totalOrders: 0,
          preferredMode: paymentMode,
        },
      });
    } else if (customerName && !customer.name) {
      customer = await this.prisma.customer.update({
        where: { id: customer.id },
        data: { name: customerName },
      });
    }

    // Create Sale linked to store & customer
    const sale = await this.prisma.sale.create({
      data: {
        storeId,
        customerId: customer.id,
        amount: totalAmount,
        mode: paymentMode,
        source: 'STOREFRONT',
        confidence: 1.0,
        metadata: {
          channel: 'dukaan-in-next',
          note: note || null,
          paymentStatus: paymentMode === 'UPI' ? 'PENDING_UPI' : 'POSTED_TO_KHATA',
        },
      },
    });

    // Create SaleItems, decrement Product.currentStock, and create linked StockMovements
    const createdItems: Array<{
      productId: string;
      name: string;
      quantity: number;
      unitPrice: number;
      lineTotal: number;
      remainingStock: number;
    }> = [];

    for (const line of preparedItems) {
      await this.prisma.saleItem.create({
        data: {
          saleId: sale.id,
          productId: line.product.id,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          lineTotal: line.lineTotal,
        },
      });

      let remainingStock = line.product.currentStock;
      if (!line.product.isService) {
        const updatedProduct = await this.prisma.product.update({
          where: { id: line.product.id },
          data: { currentStock: { decrement: line.quantity } },
        });
        remainingStock = updatedProduct.currentStock;

        await this.prisma.stockMovement.create({
          data: {
            storeId,
            productId: line.product.id,
            type: 'SALE_OUT',
            quantity: -line.quantity,
            balance: updatedProduct.currentStock,
            refType: 'SALE',
            refId: sale.id,
            source: 'APP',
            confidence: 1.0,
            note: `Storefront order ${sale.id} (${paymentMode})`,
          },
        });
      }

      createdItems.push({
        productId: line.product.id,
        name: line.product.name,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        lineTotal: line.lineTotal,
        remainingStock,
      });
    }

    // Update customer aggregates
    const nextOrders = customer.totalOrders + 1;
    const nextSales = Number((customer.totalSales + totalAmount).toFixed(2));
    await this.prisma.customer.update({
      where: { id: customer.id },
      data: {
        totalSales: nextSales,
        totalOrders: nextOrders,
        lastOrderAt: new Date(),
        preferredMode: paymentMode,
        averageOrderValue: Number((nextSales / nextOrders).toFixed(2)),
      },
    });

    const settings = (store.settings && typeof store.settings === 'object' ? store.settings : {}) as Record<
      string,
      unknown
    >;
    const upiId =
      typeof settings.upiId === 'string' && settings.upiId.trim()
        ? settings.upiId.trim()
        : `${store.id}@upi`;

    const upiUri =
      paymentMode === 'UPI'
        ? buildUpiUri({
            upiId,
            payeeName: store.name,
            amount: totalAmount,
            note: `Order ${sale.id} at ${store.name}`,
            ref: sale.id,
          })
        : null;

    return {
      id: sale.id,
      storeId,
      storeName: store.name,
      customerPhone,
      amount: totalAmount,
      mode: paymentMode,
      status: paymentMode === 'KHATA' ? 'RECORDED_IN_KHATA' : 'AWAITING_UPI_PAYMENT',
      upiUri,
      items: createdItems,
      createdAt: sale.createdAt,
    };
  }

  /**
   * Returns read-only Khata ledger entries for the authenticated shopper phone at storeId.
   * Enforces strict 401 (unauthenticated) and 403 (cross-shop or phone mismatch) boundaries.
   */
  async getShopperKhata(
    storeId: string,
    authHeader: string | undefined,
    requestedPhone?: string
  ) {
    const token = extractBearerToken(authHeader);
    const claims = verifyConsumerToken(token);

    if (claims.storeId !== storeId) {
      throw new StorefrontHttpError(403, 'Forbidden: token is not valid for this store');
    }

    if (requestedPhone) {
      const normalized = IndianPhoneSchema.safeParse(requestedPhone);
      if (!normalized.success || normalized.data !== claims.phone) {
        throw new StorefrontHttpError(403, 'Forbidden: cannot access another shopper ledger');
      }
    }

    const store = await this.prisma.store.findUnique({ where: { id: storeId } });
    if (!store) {
      throw new StorefrontHttpError(404, 'Store not found');
    }

    const customer = await this.prisma.customer.findUnique({
      where: { phone: claims.phone },
    });

    const settings = (store.settings && typeof store.settings === 'object' ? store.settings : {}) as Record<
      string,
      unknown
    >;
    const upiId =
      typeof settings.upiId === 'string' && settings.upiId.trim()
        ? settings.upiId.trim()
        : `${store.id}@upi`;

    if (!customer) {
      return {
        store: {
          id: store.id,
          name: store.name,
          address: store.address || 'Verified Neighborhood Kirana',
          upiId,
        },
        shopper: {
          phone: claims.phone,
          name: null,
        },
        pendingBalance: 0,
        totalOrders: 0,
        entries: [],
        settlementUpiUri: null,
      };
    }

    const sales = await this.prisma.sale.findMany({
      where: {
        storeId,
        customerId: customer.id,
      },
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                unit: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    let pendingBalance = 0;
    const entries = sales.map((s) => {
      const modeUpper = (s.mode || '').toUpperCase();
      if (modeUpper === 'KHATA' || modeUpper === 'UDHAAR' || modeUpper === 'CREDIT') {
        pendingBalance += s.amount;
      } else if (modeUpper === 'KHATA_SETTLEMENT' || modeUpper === 'SETTLEMENT') {
        pendingBalance -= s.amount;
      }

      return {
        id: s.id,
        date: s.createdAt,
        amount: s.amount,
        mode: s.mode,
        source: s.source,
        items: (s.items || []).map((it) => ({
          productId: it.productId,
          name: it.product?.name || 'Item',
          quantity: it.quantity,
          unitPrice: it.unitPrice,
          lineTotal: it.lineTotal,
        })),
      };
    });

    pendingBalance = Math.max(0, Number(pendingBalance.toFixed(2)));

    return {
      store: {
        id: store.id,
        name: store.name,
        address: store.address || 'Verified Neighborhood Kirana',
        upiId,
      },
      shopper: {
        phone: customer.phone,
        name: customer.name,
      },
      pendingBalance,
      totalOrders: entries.length,
      entries,
      settlementUpiUri:
        pendingBalance > 0
          ? buildUpiUri({
              upiId,
              payeeName: store.name,
              amount: pendingBalance,
              note: `Khata settlement for ${customer.phone}`,
            })
          : null,
    };
  }
}
