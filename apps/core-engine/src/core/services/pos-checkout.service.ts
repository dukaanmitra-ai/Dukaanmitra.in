/**
 * PosCheckoutService — Synchronous transactional POS checkout & GST invoice engine.
 *
 * Guarantees atomicity inside a single Prisma transaction:
 *   1. Validates store, products, quantities, and stock availability.
 *   2. Computes deterministic per-item GST (CGST+SGST for intra-state, IGST for inter-state).
 *   3. Atomically increments `InvoiceCounter` per (storeId, financialYear) for sequential numbering.
 *   4. Persists `Sale`, `SaleItem`, `Invoice`, and `StockMovement` (`SALE_OUT`) records.
 *   5. Decrements `Product.currentStock` for non-service items.
 *   6. Supports walk-in sales with `customerId = null` (no phone required) and updates
 *      customer LTV only when a customer phone number is supplied.
 */

import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import {
  calculateGstBreakdown,
  formatInvoiceNumber,
  getFinancialYear,
  GstInvoiceBreakdown,
} from './gst.service';
import { WhatsAppMunimService } from '../agents/whatsapp-munim.agent';

export const PosCheckoutItemSchema = z.object({
  productId: z.string().optional(),
  sku: z.string().optional(),
  quantity: z.number().positive('Quantity must be greater than 0'),
  unitPrice: z.number().nonnegative().optional(),
});

export const PosCheckoutRequestSchema = z.object({
  items: z.array(PosCheckoutItemSchema).min(1, 'Cart must contain at least one item'),
  paymentMode: z.enum(['CASH', 'UPI', 'UDHAAR']).default('CASH'),
  customerPhone: z.string().trim().optional().nullable(),
  customerName: z.string().trim().optional().nullable(),
  customerGstin: z.string().trim().optional().nullable(),
  buyerStateCode: z.string().trim().optional().nullable(),
  isInterState: z.boolean().optional(),
  taxInclusive: z.boolean().optional().default(true),
  allowNegativeStock: z.boolean().optional().default(false),
  baseUrl: z.string().optional(),
});

export type PosCheckoutInput = z.input<typeof PosCheckoutRequestSchema>;

export interface PosCheckoutResult {
  sale: any;
  invoice: any;
  items: any[];
  movements: any[];
  gst: GstInvoiceBreakdown;
  pdfUrl: string;
  whatsappSlip: string;
}

export class PosCheckoutService {
  private readonly munimService = new WhatsAppMunimService();

  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Executes an atomic POS checkout inside a single database transaction.
   * Any validation error or stock failure rolls back the entire transaction so
   * no partial sales, stock drift, or orphaned invoice numbers are left behind.
   */
  async checkout(storeId: string, rawInput: PosCheckoutInput): Promise<PosCheckoutResult> {
    const input = PosCheckoutRequestSchema.parse(rawInput);
    const now = new Date();
    const financialYear = getFinancialYear(now);
    const normalizedPhone = input.customerPhone?.trim() || null;

    const txResult = await this.prisma.$transaction(async (tx: any) => {
      // 1. Verify store exists
      const store = await tx.store.findUnique({ where: { id: storeId } });
      if (!store) {
        throw new Error(`Store not found: ${storeId}`);
      }

      // 2. Resolve and validate all line items before mutating anything
      const resolvedItems: Array<{
        product: any;
        quantity: number;
        unitPrice: number;
      }> = [];

      // Track aggregate requested qty per productId in case the same product appears twice
      const requestedQtyByProduct = new Map<string, number>();

      for (const line of input.items) {
        if (!line.productId && !line.sku) {
          throw new Error('Each line item must specify productId or sku');
        }

        const product = line.productId
          ? await tx.product.findFirst({ where: { id: line.productId, storeId, isActive: true } })
          : await tx.product.findUnique({ where: { storeId_sku: { storeId, sku: line.sku! } } });

        if (!product || !product.isActive) {
          throw new Error(`Product not found or inactive: ${line.productId || line.sku}`);
        }

        const nextTotalQty = (requestedQtyByProduct.get(product.id) || 0) + line.quantity;
        requestedQtyByProduct.set(product.id, nextTotalQty);

        if (!product.isService && !input.allowNegativeStock && product.currentStock < nextTotalQty) {
          throw new Error(
            `Insufficient stock for ${product.name} (available: ${product.currentStock}, requested: ${nextTotalQty})`
          );
        }

        resolvedItems.push({
          product,
          quantity: line.quantity,
          unitPrice: line.unitPrice !== undefined ? line.unitPrice : product.sellPrice,
        });
      }

      // 3. Compute deterministic GST breakdown
      const gst = calculateGstBreakdown(
        resolvedItems.map(({ product, quantity, unitPrice }) => ({
          productId: product.id,
          sku: product.sku,
          name: product.name,
          hsn: product.hsn,
          quantity,
          unitPrice,
          taxRate: product.taxRate ?? 0,
        })),
        {
          storeGstin: store.gstin,
          buyerGstin: input.customerGstin,
          buyerStateCode: input.buyerStateCode,
          isInterState: input.isInterState,
          taxInclusive: input.taxInclusive ?? true,
        }
      );

      // 4. Optional customer upsert & LTV aggregation (skipped for walk-in sales without phone)
      let customerId: string | null = null;
      if (normalizedPhone) {
        let customer = await tx.customer.findUnique({ where: { phone: normalizedPhone } });
        if (!customer) {
          customer = await tx.customer.create({
            data: {
              phone: normalizedPhone,
              name: input.customerName || null,
              totalSales: gst.grandTotal,
              totalOrders: 1,
              lastOrderAt: now,
              preferredMode: input.paymentMode,
              averageOrderValue: gst.grandTotal,
            },
          });
        } else {
          const newTotalSales = customer.totalSales + gst.grandTotal;
          const newTotalOrders = customer.totalOrders + 1;
          customer = await tx.customer.update({
            where: { id: customer.id },
            data: {
              name: customer.name || input.customerName || null,
              totalSales: newTotalSales,
              totalOrders: newTotalOrders,
              lastOrderAt: now,
              preferredMode: input.paymentMode,
              averageOrderValue: newTotalOrders > 0 ? newTotalSales / newTotalOrders : 0,
            },
          });
        }
        customerId = customer.id;
      }

      // 5. Atomic sequential per-store financial-year invoice counter
      const counter = await tx.invoiceCounter.upsert({
        where: { storeId_financialYear: { storeId, financialYear } },
        update: { lastSeq: { increment: 1 } },
        create: { storeId, financialYear, lastSeq: 1 },
      });
      const invoiceNumber = formatInvoiceNumber(financialYear, counter.lastSeq);

      // 6. Create Sale record
      const sale = await tx.sale.create({
        data: {
          storeId,
          customerId,
          amount: gst.grandTotal,
          mode: input.paymentMode,
          source: 'POS',
          confidence: 1.0,
          metadata: {
            invoiceNumber,
            financialYear,
            isInterState: gst.isInterState,
            subtotal: gst.subtotal,
            taxAmount: gst.taxAmount,
            cgstAmount: gst.cgstAmount,
            sgstAmount: gst.sgstAmount,
            igstAmount: gst.igstAmount,
          },
        },
      });

      // 7. Create SaleItem rows, decrement Product.currentStock, and create StockMovement (SALE_OUT)
      const createdItems: any[] = [];
      const createdMovements: any[] = [];

      for (let i = 0; i < resolvedItems.length; i++) {
        const { product } = resolvedItems[i];
        const line = gst.items[i];

        const saleItem = await tx.saleItem.create({
          data: {
            saleId: sale.id,
            productId: product.id,
            name: line.name,
            hsn: line.hsn === 'N/A' ? null : line.hsn,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            taxRate: line.taxRate,
            taxableValue: line.taxableValue,
            cgstAmount: line.cgstAmount,
            sgstAmount: line.sgstAmount,
            igstAmount: line.igstAmount,
            lineTotal: line.lineTotal,
          },
        });
        createdItems.push(saleItem);

        let updatedBalance = product.currentStock;
        if (!product.isService) {
          const updatedProduct = await tx.product.update({
            where: { id: product.id },
            data: { currentStock: { decrement: line.quantity } },
          });
          updatedBalance = updatedProduct.currentStock;
        }

        const movement = await tx.stockMovement.create({
          data: {
            storeId,
            productId: product.id,
            type: 'SALE_OUT',
            quantity: -Math.abs(line.quantity),
            balance: updatedBalance,
            refType: 'SALE',
            refId: sale.id,
            source: 'APP',
            confidence: 1.0,
            note: `POS Checkout ${invoiceNumber}`,
          },
        });
        createdMovements.push(movement);
      }

      // 8. Create GST Invoice record
      const invoice = await tx.invoice.create({
        data: {
          invoiceNumber,
          financialYear,
          storeId,
          saleId: sale.id,
          customerId,
          customerName: input.customerName || null,
          customerPhone: normalizedPhone,
          customerGstin: input.customerGstin || null,
          placeOfSupply: gst.buyerStateCode || gst.storeStateCode || null,
          isInterState: gst.isInterState,
          storeName: store.name,
          storeGstin: store.gstin || null,
          subtotal: gst.subtotal,
          cgstAmount: gst.cgstAmount,
          sgstAmount: gst.sgstAmount,
          igstAmount: gst.igstAmount,
          taxAmount: gst.taxAmount,
          grandTotal: gst.grandTotal,
          paymentMode: input.paymentMode,
          taxSummary: {
            slabs: gst.slabSummary,
            hsn: gst.hsnSummary,
          },
        },
      });

      return { store, sale, invoice, createdItems, createdMovements, gst };
    });

    const pdfPath = `/api/invoices/${txResult.invoice.id}/pdf`;
    const pdfUrl = input.baseUrl ? `${input.baseUrl.replace(/\/$/, '')}${pdfPath}` : pdfPath;

    const whatsappSlip = this.munimService.generateInvoiceSlip({
      invoiceNumber: txResult.invoice.invoiceNumber,
      storeName: txResult.store.name,
      storePhone: txResult.store.phone,
      storeGstin: txResult.store.gstin || undefined,
      customerName: txResult.invoice.customerName || undefined,
      customerPhone: txResult.invoice.customerPhone || undefined,
      items: txResult.gst.items.map((item) => ({
        name: item.name,
        hsn: item.hsn,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        taxRate: item.taxRate,
        taxableValue: item.taxableValue,
        cgst: item.cgstAmount,
        sgst: item.sgstAmount,
        igst: item.igstAmount,
        total: item.lineTotal,
      })),
      subtotal: txResult.gst.subtotal,
      isInterState: txResult.gst.isInterState,
      cgstAmount: txResult.gst.cgstAmount,
      sgstAmount: txResult.gst.sgstAmount,
      igstAmount: txResult.gst.igstAmount,
      gstAmount: txResult.gst.taxAmount,
      taxSlabs: txResult.gst.slabSummary,
      total: txResult.gst.grandTotal,
      mode: input.paymentMode,
      pdfUrl,
    });

    return {
      sale: txResult.sale,
      invoice: txResult.invoice,
      items: txResult.createdItems,
      movements: txResult.createdMovements,
      gst: txResult.gst,
      pdfUrl,
      whatsappSlip,
    };
  }

  /**
   * Returns a read-only preview of the next financial-year invoice number for UI display.
   */
  async getNextInvoiceNumberPreview(storeId: string): Promise<{ financialYear: string; nextInvoiceNumber: string; nextSeq: number }> {
    const financialYear = getFinancialYear(new Date());
    const existing = await this.prisma.invoiceCounter.findUnique({
      where: { storeId_financialYear: { storeId, financialYear } },
    });
    const nextSeq = (existing?.lastSeq ?? 0) + 1;
    return {
      financialYear,
      nextSeq,
      nextInvoiceNumber: formatInvoiceNumber(financialYear, nextSeq),
    };
  }

  /**
   * Fetches an invoice along with its store and line items for PDF generation or viewing.
   */
  async getInvoiceWithItems(invoiceId: string) {
    return this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        store: true,
        sale: {
          include: {
            items: {
              include: { product: true },
            },
          },
        },
      },
    });
  }
}
