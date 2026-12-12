import { PrismaClient } from '@prisma/client';
import { z } from 'zod';

export const LedgerMirrorSchema = z.object({
  correlationId: z.string().trim().min(1),
  firestoreEntryId: z.string().trim().min(1).optional(),
  shopId: z.string().trim().min(1),
  customerPhone: z.string().trim().min(10).max(16),
  customerName: z.string().trim().max(120).optional(),
  amount: z.number().positive(),
  type: z.enum(['credit', 'payment']),
  item: z.string().trim().max(240).optional(),
  source: z.string().trim().min(1).default('app'),
  sequenceNumber: z.number().int().positive(),
  previousHash: z.string().trim().min(64).max(64),
  entryHash: z.string().trim().min(64).max(64),
  recordedAt: z.string().datetime(),
});

export type LedgerMirrorInput = z.infer<typeof LedgerMirrorSchema>;

export interface LedgerMirrorResult {
  idempotent: boolean;
  entryId: string;
  correlationId: string;
  customerId: string;
  customerTotalUdhaar: number;
}

const DIGITS_ONLY = /\D/g;

export function normalizeMirrorPhone(raw: string): string {
  const trimmed = raw.trim();
  const hasLeadingPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(DIGITS_ONLY, '');

  if (!hasLeadingPlus && digits.length === 10) {
    return `+91${digits}`;
  }
  if (!hasLeadingPlus && digits.length === 11 && digits.startsWith('0')) {
    return `+91${digits.slice(1)}`;
  }
  if (!hasLeadingPlus && digits.length === 12 && digits.startsWith('91')) {
    return `+${digits}`;
  }
  if (digits.length >= 10 && digits.length <= 15) {
    return `+${digits}`;
  }
  throw new Error(`Invalid customerPhone "${raw}"`);
}

export class LedgerMirrorService {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Idempotently mirrors a hash-chained Firestore ledger entry into PostgreSQL.
   * Uses correlationId as the idempotency key so retries never double-count
   * Customer.totalUdhaar.
   */
  async mirrorEntry(rawInput: unknown): Promise<LedgerMirrorResult> {
    const input = LedgerMirrorSchema.parse(rawInput);
    const normalizedPhone = normalizeMirrorPhone(input.customerPhone);
    const normalizedAmount = Number(input.amount.toFixed(2));
    const udhaarDelta = input.type === 'credit' ? normalizedAmount : -normalizedAmount;

    return await this.prisma.$transaction(async (tx) => {
      const existing = await tx.ledgerEntry.findUnique({
        where: { correlationId: input.correlationId },
        include: { customer: true },
      });

      if (existing) {
        return {
          idempotent: true,
          entryId: existing.id,
          correlationId: existing.correlationId,
          customerId: existing.customerId,
          customerTotalUdhaar: existing.customer.totalUdhaar,
        };
      }

      const customer = await tx.customer.upsert({
        where: { phone: normalizedPhone },
        create: {
          phone: normalizedPhone,
          name: input.customerName || `Grahak ${normalizedPhone.slice(-4)}`,
          totalUdhaar: udhaarDelta,
          totalSales: normalizedAmount,
          totalOrders: 1,
          lastOrderAt: new Date(input.recordedAt),
        },
        update: {
          ...(input.customerName ? { name: input.customerName } : {}),
          totalUdhaar: { increment: udhaarDelta },
          totalSales: { increment: normalizedAmount },
          totalOrders: { increment: 1 },
          lastOrderAt: new Date(input.recordedAt),
        },
      });

      const entry = await tx.ledgerEntry.create({
        data: {
          correlationId: input.correlationId,
          firestoreEntryId: input.firestoreEntryId,
          shopId: input.shopId,
          customerId: customer.id,
          customerPhone: normalizedPhone,
          customerName: input.customerName || customer.name,
          amount: normalizedAmount,
          type: input.type,
          item: input.item || 'Saman',
          source: input.source,
          sequenceNumber: input.sequenceNumber,
          previousHash: input.previousHash,
          entryHash: input.entryHash,
          recordedAt: new Date(input.recordedAt),
        },
      });

      return {
        idempotent: false,
        entryId: entry.id,
        correlationId: entry.correlationId,
        customerId: customer.id,
        customerTotalUdhaar: customer.totalUdhaar,
      };
    });
  }
}
