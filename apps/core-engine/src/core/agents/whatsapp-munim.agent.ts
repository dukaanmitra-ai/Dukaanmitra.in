import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../events/event-router';
import { EventType, EventSource } from '../events/types';

export interface MunimLineItem {
  name: string;
  quantity: number;
  unitPrice: number;
  total: number;
}

export interface MunimParsedIntent {
  intent: 'UDHAAR_ENTRY' | 'JAMA_ENTRY' | 'INSTANT_SALE' | 'BALANCE_INQUIRY' | 'DAILY_SUMMARY' | 'UNKNOWN';
  customerName?: string;
  phone?: string;
  amount?: number;
  mode: 'CASH' | 'UPI' | 'UDHAAR' | 'ONLINE' | 'UNKNOWN';
  items?: MunimLineItem[];
  rawText: string;
  confidence: number;
  requiresConfirmation?: boolean;
}

export interface InvoiceSlipInput {
  invoiceNumber: string;
  storeName: string;
  storePhone?: string;
  customerName?: string;
  customerPhone?: string;
  items: MunimLineItem[];
  subtotal: number;
  gstRate?: number; // e.g. 5 for 5% GST
  gstAmount?: number;
  total: number;
  mode: string;
  upiVpa?: string;
  date?: string;
}

export interface ReminderSlipInput {
  storeName: string;
  customerName: string;
  balanceAmount: number;
  daysPending?: number;
  upiVpa?: string;
  storePhone?: string;
}

export class WhatsAppMunimService {
  /**
   * Parses natural language Hindi, Hinglish, and English Kirana billing messages into structured Munim intents.
   */
  public parseMunimMessage(text: string): MunimParsedIntent {
    const raw = text.trim();
    const lower = raw.toLowerCase();

    // 1. Udhaar (Credit) Sale Pattern: e.g. "Ramesh ko 200 ka atta udhaar diya", "Sunil udhaar 500", "Credit 350 to Mohan"
    const udhaarRegex = /(?:([a-zA-Z\u0900-\u097F]+)\s*(?:ko|ka|ne|se)?\s*)?(?:₹|rs\.?|rupees?|inr)?\s*(\d+(?:,\d+)*(?:\.\d{1,2})?)\s*(?:₹|rs\.?|rupees?|rupaye|ka|ki)?\s*(?:(?:ke|ka|ki)?\s*([a-zA-Z\u0900-\u097F\s]+))?\s*(?:udhaar|credit|baki|khata)\s*(?:diya|likho|chadhao|karo)?/i;
    const udhaarMatch = lower.match(udhaarRegex) || lower.match(/(?:udhaar|credit|baki)\s*(?:₹|rs\.?|rupees?)?\s*(\d+(?:,\d+)*(?:\.\d{1,2})?)\s*(?:ko|to)?\s*([a-zA-Z\u0900-\u097F]+)/i);

    if (lower.includes('udhaar') || lower.includes('udhar') || lower.includes('credit') || lower.includes('baki') || lower.includes('khate')) {
      const amtMatch = lower.match(/(?:₹|rs\.?|rupees?|inr)?\s*(\d+(?:,\d+)*(?:\.\d{1,2})?)\s*(?:₹|rs\.?|rupees?|rupaye)?/);
      const amount = amtMatch ? parseFloat(amtMatch[1].replace(/,/g, '')) : undefined;

      // Extract customer name
      const words = raw.split(/\s+/);
      let customerName = 'Grahak';
      for (const w of words) {
        const clean = w.replace(/[^\w\u0900-\u097F]/g, '');
        if (clean && !['udhaar', 'udhar', 'credit', 'baki', 'khata', 'ko', 'ka', 'ki', 'diya', 'likho', 'rs', 'rupees', 'inr', 'sale', 'me', 'mein'].includes(clean.toLowerCase()) && isNaN(Number(clean))) {
          customerName = clean;
          break;
        }
      }

      if (amount && amount > 0) {
        return {
          intent: 'UDHAAR_ENTRY',
          customerName,
          amount,
          mode: 'UDHAAR',
          rawText: raw,
          confidence: 0.92,
          requiresConfirmation: amount >= 500, // Maker-checker for high-value credit
        };
      }
    }

    // 2. Jama (Settlement / Payment Received): e.g. "Ramesh ne 200 jama kiya", "Received 500 cash from Suresh"
    if (lower.includes('jama') || lower.includes('vasooli') || lower.includes('settle') || lower.includes('paid back') || lower.includes('received from')) {
      const amtMatch = lower.match(/(?:₹|rs\.?|rupees?|inr)?\s*(\d+(?:,\d+)*(?:\.\d{1,2})?)/);
      const amount = amtMatch ? parseFloat(amtMatch[1].replace(/,/g, '')) : undefined;

      let mode: 'CASH' | 'UPI' = 'CASH';
      if (lower.includes('upi') || lower.includes('online') || lower.includes('phonepe') || lower.includes('paytm') || lower.includes('gpay')) {
        mode = 'UPI';
      }

      let customerName = 'Grahak';
      const words = raw.split(/\s+/);
      for (const w of words) {
        const clean = w.replace(/[^\w\u0900-\u097F]/g, '');
        if (clean && !['jama', 'vasooli', 'settle', 'received', 'from', 'ne', 'se', 'diya', 'kiya', 'cash', 'upi', 'rs', 'rupees'].includes(clean.toLowerCase()) && isNaN(Number(clean))) {
          customerName = clean;
          break;
        }
      }

      if (amount && amount > 0) {
        return {
          intent: 'JAMA_ENTRY',
          customerName,
          amount,
          mode,
          rawText: raw,
          confidence: 0.94,
        };
      }
    }

    // 3. Daily Summary: e.g. "Aaj ka hisab", "Today sales", "Bikri summary", "Aaj ki bikri"
    if (lower.includes('aaj ka') || lower.includes('aaj ki') || lower.includes('today') || lower.includes('summary') || lower.includes('din bhar ki bikri')) {
      return {
        intent: 'DAILY_SUMMARY',
        mode: 'UNKNOWN',
        rawText: raw,
        confidence: 0.95,
      };
    }

    // 4. Balance / Hisab Inquiry: e.g. "Ramesh ka hisab batao", "Kitna baki hai", "Khata check"
    if (lower.includes('hisab') || lower.includes('balance') || lower.includes('khata dikhao') || lower.includes('kitna baki')) {
      let customerName = 'All';
      const words = raw.split(/\s+/);
      for (const w of words) {
        const clean = w.replace(/[^\w\u0900-\u097F]/g, '');
        if (clean && !['hisab', 'balance', 'khata', 'dikhao', 'batao', 'ka', 'ki', 'kitna', 'baki', 'hai'].includes(clean.toLowerCase())) {
          customerName = clean;
          break;
        }
      }

      return {
        intent: 'BALANCE_INQUIRY',
        customerName,
        mode: 'UNKNOWN',
        rawText: raw,
        confidence: 0.88,
      };
    }

    // 5. Instant Sale (Cash, UPI, Online): e.g. "Cash sale Rs 450", "PhonePe se 350 online mila", "350 mila UPI", "Rs 600 bikri"
    if (
      lower.includes('sale') || lower.includes('bikri') || lower.includes('mila') ||
      lower.includes('aaya') || lower.includes('paid') || lower.includes('received') ||
      lower.includes('phonepe') || lower.includes('gpay') || lower.includes('paytm') ||
      lower.includes('upi') || lower.includes('cash') || /(?:₹|rs\.?|rupees?|inr)/.test(lower)
    ) {
      const amtMatch = lower.match(/(?:₹|rs\.?|rupees?|inr)?\s*(\d+(?:,\d+)*(?:\.\d{1,2})?)/);
      if (amtMatch && amtMatch[1]) {
        const amount = parseFloat(amtMatch[1].replace(/,/g, ''));
        if (amount > 0) {
          let mode: 'CASH' | 'UPI' | 'ONLINE' = 'CASH';
          if (lower.includes('upi') || lower.includes('online') || lower.includes('phonepe') || lower.includes('paytm') || lower.includes('gpay')) {
            mode = 'UPI';
          }

          return {
            intent: 'INSTANT_SALE',
            amount,
            mode,
            rawText: raw,
            confidence: 0.90,
          };
        }
      }
    }

    return {
      intent: 'UNKNOWN',
      mode: 'UNKNOWN',
      rawText: raw,
      confidence: 0.3,
    };
  }

  /**
   * Generates a WhatsApp-native digital invoice slip with GST breakdown and UPI payment deep-link.
   */
  public generateInvoiceSlip(data: InvoiceSlipInput): string {
    const dateStr = data.date || new Date().toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    const lines = [
      '🧾 *DUKAANMITRA MUNIM BILL*',
      '━━━━━━━━━━━━━━━━━━━━━━━━',
      `🏪 *${data.storeName.toUpperCase()}*`,
      data.storePhone ? `📞 Sampark: ${data.storePhone}` : '',
      `📄 Bill No: #${data.invoiceNumber}`,
      `📅 Dinank: ${dateStr}`,
      data.customerName ? `👤 Grahak: ${data.customerName}` : '',
      '━━━━━━━━━━━━━━━━━━━━━━━━',
      '*Madad / Items:*',
    ];

    if (data.items && data.items.length > 0) {
      for (const item of data.items) {
        lines.push(` • ${item.name} (Qty ${item.quantity} x ₹${item.unitPrice}) = *₹${item.total.toFixed(2)}*`);
      }
    } else {
      lines.push(` • Retail Bill Item: *₹${data.subtotal.toFixed(2)}*`);
    }

    lines.push('━━━━━━━━━━━━━━━━━━━━━━━━');
    lines.push(`💵 Subtotal: ₹${data.subtotal.toFixed(2)}`);

    if (data.gstAmount && data.gstAmount > 0) {
      const cgst = (data.gstAmount / 2).toFixed(2);
      const sgst = (data.gstAmount / 2).toFixed(2);
      lines.push(`🏷️ CGST (${(data.gstRate || 5) / 2}%): ₹${cgst}`);
      lines.push(`🏷️ SGST (${(data.gstRate || 5) / 2}%): ₹${sgst}`);
    }

    lines.push(`💰 *KUL RAKAM: ₹${data.total.toFixed(2)}*`);
    lines.push(`💳 Bhugtan Mode: *${data.mode.toUpperCase()}*`);
    lines.push('━━━━━━━━━━━━━━━━━━━━━━━━');

    if (data.upiVpa) {
      const upiUrl = `upi://pay?pa=${encodeURIComponent(data.upiVpa)}&pn=${encodeURIComponent(data.storeName)}&am=${data.total.toFixed(2)}&cu=INR&tn=Bill-${data.invoiceNumber}`;
      lines.push(`📲 *UPI se turant bhugtan karein:*`);
      lines.push(upiUrl);
      lines.push('━━━━━━━━━━━━━━━━━━━━━━━━');
    }

    lines.push('🙏 *DukaanMitra Digital Munim dwara surakshit!*');
    lines.push('🌾 _Vocal for Local — Apni Dukaan, Digital Pehchaan_');

    return lines.filter(Boolean).join('\n');
  }

  /**
   * Generates a respectful, relationship-preserving WhatsApp Udhaar payment reminder slip.
   */
  public generateReminderSlip(data: ReminderSlipInput): string {
    const lines = [
      `🙏 *Namaste ${data.customerName} ji!*`,
      '',
      `Aapki apni dukaan *${data.storeName}* ki taraf se pranaam.`,
      `Aapke khate mein kul pichla udhaar: *₹${data.balanceAmount.toFixed(2)}* baaki hai.`,
    ];

    if (data.daysPending && data.daysPending > 0) {
      lines.push(`⏳ Pichle ${data.daysPending} dinon se baaki.`);
    }

    if (data.upiVpa) {
      const upiUrl = `upi://pay?pa=${encodeURIComponent(data.upiVpa)}&pn=${encodeURIComponent(data.storeName)}&am=${data.balanceAmount.toFixed(2)}&cu=INR&tn=Udhaar-Chukta`;
      lines.push('');
      lines.push('Aap neeche diye gaye link par tap karke GooglePay/PhonePe/Paytm se asani se bhugtan kar sakte hain:');
      lines.push(`👉 *${upiUrl}*`);
    }

    lines.push('');
    lines.push('Kisi bhi jaankari ke liye dukan par sampark karein.');
    lines.push('Aapka din shubh ho! 🌾');

    return lines.join('\n');
  }

  /**
   * Generates an interactive maker-checker safety confirmation slip for high-value WhatsApp transactions.
   */
  public generateConfirmationSlip(proposalId: string, intent: MunimParsedIntent): string {
    return [
      '⚠️ *PUSHTI KIJIYE (CONFIRM ENTRY)*',
      '━━━━━━━━━━━━━━━━━━━━━━━━',
      `👤 Grahak: *${intent.customerName || 'Customer'}*`,
      `💰 Rakam: *₹${(intent.amount || 0).toFixed(2)}*`,
      `📋 Kism: *${intent.intent === 'UDHAAR_ENTRY' ? 'Udhaar Khata (Credit)' : 'Jama (Settlement)'}*`,
      '━━━━━━━━━━━━━━━━━━━━━━━━',
      'Kripya pushti ke liye reply karein:',
      '👉 *1* ya *HAAN* — Khate mein save karein',
      '👉 *2* ya *NAHI* — Cancel karein',
      `[Proposal ID: ${proposalId.slice(0, 8)}]`,
    ].join('\n');
  }
}

export interface MunimProcessResult extends MunimParsedIntent {
  persisted?: boolean;
  customerId?: string;
  saleId?: string;
  balance?: number;
  summary?: {
    creditIssued: number;
    paymentsCollected: number;
    instantSales: number;
    totalPendingUdhaar: number;
    transactionCount: number;
  };
  reply?: string;
}

export class WhatsAppMunimAgent {
  private service: WhatsAppMunimService;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly eventRouter: EventRouter
  ) {
    this.service = new WhatsAppMunimService();
  }

  public getService(): WhatsAppMunimService {
    return this.service;
  }

  private async runInTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    if (typeof (this.prisma as any)?.$transaction === 'function') {
      return (this.prisma as any).$transaction(async (tx: any) => fn(tx));
    }
    return fn(this.prisma);
  }

  private async findCustomer(tx: any, phone: string, customerName?: string): Promise<any | null> {
    const cleanName = customerName?.trim();
    if (cleanName && cleanName.toLowerCase() !== 'grahak' && cleanName.toLowerCase() !== 'all') {
      if (typeof tx?.customer?.findFirst === 'function') {
        const byName = await tx.customer.findFirst({
          where: { name: { equals: cleanName, mode: 'insensitive' } },
        });
        if (byName) return byName;
      }
      const syntheticPhone = `khata:${cleanName.toLowerCase()}`;
      if (typeof tx?.customer?.findUnique === 'function') {
        const bySynthetic = await tx.customer.findUnique({
          where: { phone: syntheticPhone },
        });
        if (bySynthetic) return bySynthetic;
      }
      return null;
    }

    if (typeof tx?.customer?.findUnique === 'function') {
      return tx.customer.findUnique({ where: { phone } });
    }
    return null;
  }

  private async emitEventSafely(event: {
    type: EventType;
    source: EventSource;
    payload: Record<string, any>;
  }): Promise<void> {
    if (typeof this.eventRouter?.route === 'function') {
      await this.eventRouter.route(event);
    }
  }

  async processIncomingMessage(phone: string, text: string, messageId: string): Promise<MunimProcessResult> {
    const parsed = this.service.parseMunimMessage(text);

    if (parsed.intent === 'UDHAAR_ENTRY' && parsed.amount && parsed.amount > 0) {
      const amount = parsed.amount;
      const customerLabel = parsed.customerName || 'Grahak';

      const persisted = await this.runInTransaction(async (tx) => {
        const existing = await this.findCustomer(tx, phone, parsed.customerName);
        const targetPhone =
          parsed.customerName && parsed.customerName.toLowerCase() !== 'grahak'
            ? `khata:${parsed.customerName.toLowerCase()}`
            : phone;

        const customer = existing
          ? await tx.customer.update({
              where: { id: existing.id },
              data: {
                name: existing.name || customerLabel,
                udhaarBalance: { increment: amount },
                totalSales: { increment: amount },
                totalOrders: { increment: 1 },
                lastOrderAt: new Date(),
                preferredMode: 'UDHAAR',
              },
            })
          : await tx.customer.create({
              data: {
                phone: targetPhone,
                name: customerLabel,
                udhaarBalance: amount,
                totalSales: amount,
                totalOrders: 1,
                lastOrderAt: new Date(),
                preferredMode: 'UDHAAR',
                averageOrderValue: amount,
              },
            });

        const sale = await tx.sale.create({
          data: {
            customerId: customer.id,
            amount,
            mode: 'UDHAAR',
            source: EventSource.WHATSAPP,
            confidence: parsed.confidence,
            metadata: {
              intent: 'UDHAAR_ENTRY',
              rawText: text,
              messageId,
              merchantPhone: phone,
            },
          },
        });

        return { customer, sale };
      });

      const updatedBalance = Number(persisted.customer.udhaarBalance ?? amount);

      await this.emitEventSafely({
        type: EventType.BILL_PARSED,
        source: EventSource.WHATSAPP,
        payload: {
          amount,
          mode: 'UDHAAR',
          confidence: parsed.confidence,
          phone,
          customerName: customerLabel,
          customerId: persisted.customer.id,
          udhaarBalance: updatedBalance,
          originalMessageId: messageId,
        },
      });

      const reply =
        `✅ *Khata Entry Recorded!*\n\n` +
        `👤 Customer: *${customerLabel}*\n` +
        `💰 Udhaar Added: *₹${amount.toLocaleString('en-IN')}*\n` +
        `📊 Updated Balance: *₹${updatedBalance.toLocaleString('en-IN')}*\n` +
        `🕒 Date: ${new Date().toLocaleDateString('en-IN')}`;

      return {
        ...parsed,
        persisted: true,
        customerId: persisted.customer.id,
        saleId: persisted.sale.id,
        balance: updatedBalance,
        reply,
      };
    }

    if (parsed.intent === 'JAMA_ENTRY' && parsed.amount && parsed.amount > 0) {
      const amount = parsed.amount;
      const customerLabel = parsed.customerName || 'Grahak';

      const persisted = await this.runInTransaction(async (tx) => {
        const existing = await this.findCustomer(tx, phone, parsed.customerName);
        const targetPhone =
          parsed.customerName && parsed.customerName.toLowerCase() !== 'grahak'
            ? `khata:${parsed.customerName.toLowerCase()}`
            : phone;

        const customer = existing
          ? await tx.customer.update({
              where: { id: existing.id },
              data: {
                name: existing.name || customerLabel,
                udhaarBalance: { decrement: amount },
                lastOrderAt: new Date(),
              },
            })
          : await tx.customer.create({
              data: {
                phone: targetPhone,
                name: customerLabel,
                udhaarBalance: -amount,
                totalSales: 0,
                totalOrders: 0,
                lastOrderAt: new Date(),
                preferredMode: parsed.mode,
              },
            });

        const sale = await tx.sale.create({
          data: {
            customerId: customer.id,
            amount,
            mode: parsed.mode,
            source: EventSource.WHATSAPP,
            confidence: parsed.confidence,
            metadata: {
              intent: 'JAMA_ENTRY',
              rawText: text,
              messageId,
              merchantPhone: phone,
            },
          },
        });

        return { customer, sale };
      });

      const updatedBalance = Number(persisted.customer.udhaarBalance ?? -amount);

      await this.emitEventSafely({
        type: EventType.CUSTOMER_UPDATED,
        source: EventSource.WHATSAPP,
        payload: {
          customerId: persisted.customer.id,
          phone: persisted.customer.phone,
          totalSales: Number(persisted.customer.totalSales ?? 0),
          totalOrders: Number(persisted.customer.totalOrders ?? 0),
          udhaarBalance: updatedBalance,
          lastOrderAt: new Date(),
        },
      });

      const reply =
        `✅ *Jama (Payment) Recorded!*\n\n` +
        `👤 Customer: *${customerLabel}*\n` +
        `💵 Received (${parsed.mode}): *₹${amount.toLocaleString('en-IN')}*\n` +
        `📊 Remaining Udhaar Balance: *₹${updatedBalance.toLocaleString('en-IN')}*\n` +
        `🕒 Date: ${new Date().toLocaleDateString('en-IN')}`;

      return {
        ...parsed,
        persisted: true,
        customerId: persisted.customer.id,
        saleId: persisted.sale.id,
        balance: updatedBalance,
        reply,
      };
    }

    if (parsed.intent === 'INSTANT_SALE' && parsed.amount && parsed.amount > 0) {
      const amount = parsed.amount;

      const persisted = await this.runInTransaction(async (tx) => {
        const existing = await this.findCustomer(tx, phone, parsed.customerName);
        const customer = existing
          ? await tx.customer.update({
              where: { id: existing.id },
              data: {
                totalSales: { increment: amount },
                totalOrders: { increment: 1 },
                lastOrderAt: new Date(),
                preferredMode: parsed.mode,
              },
            })
          : await tx.customer.create({
              data: {
                phone,
                name: parsed.customerName || 'Walk-in Customer',
                totalSales: amount,
                totalOrders: 1,
                udhaarBalance: 0,
                lastOrderAt: new Date(),
                preferredMode: parsed.mode,
                averageOrderValue: amount,
              },
            });

        const sale = await tx.sale.create({
          data: {
            customerId: customer.id,
            amount,
            mode: parsed.mode,
            source: EventSource.WHATSAPP,
            confidence: parsed.confidence,
            metadata: {
              intent: 'INSTANT_SALE',
              rawText: text,
              messageId,
              merchantPhone: phone,
            },
          },
        });

        return { customer, sale };
      });

      await this.emitEventSafely({
        type: EventType.BILL_PARSED,
        source: EventSource.WHATSAPP,
        payload: {
          amount,
          mode: parsed.mode,
          confidence: parsed.confidence,
          phone,
          customerName: parsed.customerName,
          customerId: persisted.customer.id,
          originalMessageId: messageId,
        },
      });

      const reply =
        `✅ *Sale Recorded!*\n\n` +
        `💰 Amount: *₹${amount.toLocaleString('en-IN')}* (${parsed.mode})\n` +
        `🕒 Date: ${new Date().toLocaleDateString('en-IN')}`;

      return {
        ...parsed,
        persisted: true,
        customerId: persisted.customer.id,
        saleId: persisted.sale.id,
        balance: Number(persisted.customer.udhaarBalance ?? 0),
        reply,
      };
    }

    if (parsed.intent === 'BALANCE_INQUIRY') {
      const targetName = parsed.customerName;
      if (targetName && targetName.toLowerCase() !== 'all') {
        const customer = await this.findCustomer(this.prisma, phone, targetName);
        if (!customer) {
          const reply = `📒 *${targetName}* ka koi pending khata nahi mila (Balance: *₹0*).`;
          return {
            ...parsed,
            persisted: false,
            balance: 0,
            reply,
          };
        }
        const liveBalance = Number(customer.udhaarBalance ?? 0);
        const reply =
          `📒 *Khata Balance — ${customer.name || targetName}*\n\n` +
          `💰 Pending Udhaar: *₹${liveBalance.toLocaleString('en-IN')}*`;
        return {
          ...parsed,
          persisted: false,
          customerId: customer.id,
          balance: liveBalance,
          reply,
        };
      }

      const pendingCustomers =
        typeof (this.prisma as any)?.customer?.findMany === 'function'
          ? await (this.prisma as any).customer.findMany({
              where: { udhaarBalance: { gt: 0 } },
              orderBy: { udhaarBalance: 'desc' },
            })
          : [];
      const totalPending = pendingCustomers.reduce(
        (sum: number, c: any) => sum + Number(c.udhaarBalance ?? 0),
        0,
      );
      const listLines = pendingCustomers
        .slice(0, 10)
        .map(
          (c: any) =>
            `• ${c.name || c.phone}: *₹${Number(c.udhaarBalance ?? 0).toLocaleString('en-IN')}*`,
        );

      const reply =
        pendingCustomers.length > 0
          ? `📒 *Pending Udhaar Khata*\n\n${listLines.join('\n')}\n\n💰 *Total Baaki:* ₹${totalPending.toLocaleString('en-IN')}`
          : `📒 Koi pending udhaar nahi hai (Total Baaki: *₹0*).`;

      return {
        ...parsed,
        persisted: false,
        balance: totalPending,
        reply,
      };
    }

    if (parsed.intent === 'DAILY_SUMMARY') {
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);

      const todaysSales =
        typeof (this.prisma as any)?.sale?.findMany === 'function'
          ? await (this.prisma as any).sale.findMany({
              where: { createdAt: { gte: startOfDay } },
            })
          : [];

      const pendingCustomers =
        typeof (this.prisma as any)?.customer?.findMany === 'function'
          ? await (this.prisma as any).customer.findMany({
              where: { udhaarBalance: { gt: 0 } },
            })
          : [];

      let creditIssued = 0;
      let paymentsCollected = 0;
      let instantSales = 0;

      for (const sale of todaysSales) {
        const intent = (sale.metadata as any)?.intent;
        const amt = Number(sale.amount ?? 0);
        if (intent === 'JAMA_ENTRY') {
          paymentsCollected += amt;
        } else if (intent === 'UDHAAR_ENTRY' || sale.mode === 'UDHAAR') {
          creditIssued += amt;
        } else {
          instantSales += amt;
        }
      }

      const totalPendingUdhaar = pendingCustomers.reduce(
        (sum: number, c: any) => sum + Number(c.udhaarBalance ?? 0),
        0,
      );

      const summary = {
        creditIssued,
        paymentsCollected,
        instantSales,
        totalPendingUdhaar,
        transactionCount: todaysSales.length,
      };

      const reply =
        `📊 *Aaj ka Hisab (Daily Summary)*\n\n` +
        `💵 Cash/UPI Bikri: *₹${instantSales.toLocaleString('en-IN')}*\n` +
        `📝 Udhaar Diya (Credit): *₹${creditIssued.toLocaleString('en-IN')}*\n` +
        `✅ Jama Vasooli (Collected): *₹${paymentsCollected.toLocaleString('en-IN')}*\n` +
        `📒 Total Pending Udhaar: *₹${totalPendingUdhaar.toLocaleString('en-IN')}*`;

      return {
        ...parsed,
        persisted: false,
        balance: totalPendingUdhaar,
        summary,
        reply,
      };
    }

    return parsed;
  }
}
