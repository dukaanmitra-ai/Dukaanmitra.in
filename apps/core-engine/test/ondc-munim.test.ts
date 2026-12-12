import assert from 'assert';
import { WhatsAppMunimService, WhatsAppMunimAgent } from '../src/core/agents/whatsapp-munim.agent';
import { BillParserAgent } from '../src/core/agents/bill-parser.agent';
import { CustomerIntelligenceAgent } from '../src/core/agents/customer-intelligence.agent';
import { EventRouter } from '../src/core/events/event-router';
import { EventStore } from '../src/core/events/event-store';
import { EventType, EventSource } from '../src/core/events/types';
import { OndcService } from '../src/core/integration/ondc.service';
import {
  buildOndcDeliveryWebhookPayload,
  emitOndcDeliveryWebhook,
  signDeliveryWebhookPayload,
} from '../src/core/integration/n8n-delivery-webhook';

async function runTestSuite() {
  console.log('🚀 Starting ONDC Integration & WhatsApp Munim Verification Suite...\n');

  // ─────────────────────────────────────────────────────────────────────────────
  // 1. WhatsApp Munim Natural Language Billing Parser
  // ─────────────────────────────────────────────────────────────────────────────
  console.log('1️⃣ Testing WhatsApp Munim Natural Language Intent Parsing...');
  const munimService = new WhatsAppMunimService();

  // A: Udhaar (Credit) Sale
  const udhaarIntent = munimService.parseMunimMessage('Ramesh ko 200 ka atta udhaar diya');
  assert.strictEqual(udhaarIntent.intent, 'UDHAAR_ENTRY');
  assert.strictEqual(udhaarIntent.amount, 200);
  assert.strictEqual(udhaarIntent.mode, 'UDHAAR');
  assert(udhaarIntent.customerName?.toLowerCase().includes('ramesh'), `Expected customer name Ramesh, got ${udhaarIntent.customerName}`);
  console.log('   ✓ Parsed Udhaar Entry:', udhaarIntent);

  // B: High-Value Udhaar triggering Maker-Checker
  const highUdhaar = munimService.parseMunimMessage('Sunil 1200 udhaar');
  assert.strictEqual(highUdhaar.intent, 'UDHAAR_ENTRY');
  assert.strictEqual(highUdhaar.amount, 1200);
  assert.strictEqual(highUdhaar.requiresConfirmation, true, 'High-value credit must require maker-checker confirmation');
  console.log('   ✓ High-Value Udhaar Maker-Checker Flag:', highUdhaar);

  // C: Jama (Payment settlement)
  const jamaIntent = munimService.parseMunimMessage('Suresh ne 500 jama kiya cash');
  assert.strictEqual(jamaIntent.intent, 'JAMA_ENTRY');
  assert.strictEqual(jamaIntent.amount, 500);
  assert.strictEqual(jamaIntent.mode, 'CASH');
  console.log('   ✓ Parsed Jama Entry:', jamaIntent);

  // D: Instant UPI Sale
  const upiIntent = munimService.parseMunimMessage('PhonePe se 350 online mila');
  assert.strictEqual(upiIntent.intent, 'INSTANT_SALE');
  assert.strictEqual(upiIntent.amount, 350);
  assert.strictEqual(upiIntent.mode, 'UPI');
  console.log('   ✓ Parsed Instant UPI Sale:', upiIntent);

  // E: Hisab-Kitab / Balance Inquiry
  const hisabIntent = munimService.parseMunimMessage('Ramesh ka hisab batao');
  assert.strictEqual(hisabIntent.intent, 'BALANCE_INQUIRY');
  console.log('   ✓ Parsed Khata Balance Inquiry:', hisabIntent);

  // F: Daily Summary
  const summaryIntent = munimService.parseMunimMessage('Aaj ka hisab dikhao');
  assert.strictEqual(summaryIntent.intent, 'DAILY_SUMMARY');
  console.log('   ✓ Parsed Daily Summary Query:', summaryIntent);

  // ─────────────────────────────────────────────────────────────────────────────
  // 2. WhatsApp Munim Slip Generators (Invoice, Reminder, Maker-Checker)
  // ─────────────────────────────────────────────────────────────────────────────
  console.log('\n2️⃣ Testing Digital Invoices & WhatsApp Reminder Slip Generators...');

  const sampleInvoiceSlip = munimService.generateInvoiceSlip({
    invoiceNumber: 'INV-2026-0042',
    storeName: 'Gupta General Store',
    storePhone: '+919876543210',
    customerName: 'Aakash Verma',
    items: [
      { name: 'Atta 5kg', quantity: 1, unitPrice: 220, total: 220 },
      { name: 'Mustard Oil 1L', quantity: 2, unitPrice: 140, total: 280 },
    ],
    subtotal: 500,
    gstRate: 5,
    gstAmount: 25,
    total: 525,
    mode: 'UPI',
    upiVpa: 'guptastore@upi',
  });
  assert(sampleInvoiceSlip.includes('DUKAANMITRA MUNIM BILL'), 'Invoice must have title header');
  assert(sampleInvoiceSlip.includes('GUPTA GENERAL STORE'), 'Invoice must have store name');
  assert(sampleInvoiceSlip.includes('₹525.00'), 'Invoice must have grand total');
  assert(sampleInvoiceSlip.includes('upi://pay?pa=guptastore%40upi'), 'Invoice must have UPI payment link');
  console.log('   ✓ Digital Invoice Slip Generated Successfully:\n', sampleInvoiceSlip);

  const sampleReminder = munimService.generateReminderSlip({
    storeName: 'Gupta General Store',
    customerName: 'Aakash ji',
    balanceAmount: 450,
    daysPending: 7,
    upiVpa: 'guptastore@upi',
  });
  assert(sampleReminder.includes('₹450.00'), 'Reminder must include balance');
  assert(sampleReminder.includes('upi://pay?pa=guptastore%40upi'), 'Reminder must include UPI link');
  console.log('\n   ✓ Respectful Udhaar Reminder Slip Generated:\n', sampleReminder);

  const sampleConfirm = munimService.generateConfirmationSlip('prop_test_123', udhaarIntent);
  assert(sampleConfirm.includes('PUSHTI KIJIYE'), 'Confirmation must have header');
  assert(sampleConfirm.includes('HAAN'), 'Confirmation must have approval option');
  console.log('\n   ✓ Maker-Checker Confirmation Slip Generated:\n', sampleConfirm);

  // ─────────────────────────────────────────────────────────────────────────────
  // 3. BillParserAgent Integration Verification
  // ─────────────────────────────────────────────────────────────────────────────
  console.log('\n3️⃣ Testing BillParserAgent Integration with WhatsApp Munim...');
  const billParser = new BillParserAgent(null as any, null as any);
  const parsedSale = billParser.parseBillFromText('Sale ₹450 paid via cash');
  assert.strictEqual(parsedSale?.amount, 450);
  assert.strictEqual(parsedSale?.mode, 'CASH');

  const parsedMunimText = billParser.parseBillFromText('Ramesh ko 300 ka udhaar diya');
  assert.strictEqual(parsedMunimText?.amount, 300);
  assert.strictEqual(parsedMunimText?.mode, 'UDHAAR');
  console.log('   ✓ BillParserAgent correctly handles natural Hindi/Hinglish udhaar and cash sales.');

  // ─────────────────────────────────────────────────────────────────────────────
  // 4. ONDC Beckn Protocol v1.2 Implementation Suite
  // ─────────────────────────────────────────────────────────────────────────────
  console.log('\n4️⃣ Testing ONDC Protocol v1.2 Full Lifecycle (Search -> Select -> Init -> Confirm -> Status -> Cancel)...');
  const mockPrisma = {
    customer: {
      findUnique: async () => null,
      create: async (args: any) => ({ id: 'cust_ondc_test', ...args.data }),
      update: async (args: any) => ({ id: 'cust_ondc_test', ...args.data }),
    },
    sale: {
      create: async (args: any) => ({ id: 'sale_ondc_test', ...args.data }),
    },
  } as any;

  const ondcService = new OndcService(mockPrisma);

  const baseContext = {
    domain: 'nic2004:52110',
    country: 'IND',
    city: 'std:011',
    action: 'search' as const,
    core_version: '1.2.0',
    bap_id: 'buyerapp.ondc.org',
    bap_uri: 'https://buyerapp.ondc.org/protocol/v1',
    bpp_id: 'bpp.dukaanmitra.in',
    bpp_uri: 'https://api.dukaanmitra.in/ondc',
    transaction_id: 'txn_ondc_2026_001',
    message_id: 'msg_ondc_2026_001',
    timestamp: new Date().toISOString(),
  };

  // Step A: Search / Discovery
  const searchRes = await ondcService.handleSearch({
    context: baseContext,
    message: {
      intent: {
        item: { descriptor: { name: 'Atta' } },
      },
    },
  });
  assert.strictEqual(searchRes.context.action, 'on_search');
  const bppProviders = searchRes.message.catalog['bpp/providers'];
  assert(bppProviders.length > 0, 'Catalog must contain providers');
  assert(bppProviders[0].items.length > 0, 'Catalog must contain items');
  console.log(`   ✓ ONDC on_search returned ${bppProviders[0].items.length} items for intent "Atta"`);

  // Step B: Select / Quote
  const selectRes = ondcService.handleSelect({
    context: { ...baseContext, action: 'select' },
    message: {
      order: {
        provider: { id: 'dm_kirana_central_01' },
        items: [
          { id: 'sku_atta_5kg', quantity: { count: 1 } },
          { id: 'sku_oil_1l', quantity: { count: 2 } },
        ],
      },
    },
  });
  assert.strictEqual(selectRes.context.action, 'on_select');
  const quotePrice = parseFloat(selectRes.message.order.quote.price.value);
  assert(quotePrice > 500, `Quote should include items + taxes + delivery, got ₹${quotePrice}`);
  console.log(`   ✓ ONDC on_select calculated itemized quote: ₹${quotePrice} (with CGST, SGST & delivery fees)`);

  // Step C: Init / Address Setup
  const initRes = ondcService.handleInit({
    context: { ...baseContext, action: 'init' },
    message: {
      order: {
        provider: { id: 'dm_kirana_central_01' },
        items: [{ id: 'sku_atta_5kg', quantity: { count: 1 } }],
        billing: {
          name: 'Rahul Sharma',
          phone: '+919811122233',
          address: { door: 'Flat 402', street: 'MG Road', city: 'New Delhi', state: 'Delhi', area_code: '110001' },
        },
        fulfillments: [
          {
            id: 'ful_1',
            type: 'Delivery',
            end: {
              location: { gps: '28.6139,77.2090', address: { door: '402', street: 'MG Road', city: 'New Delhi', state: 'Delhi', area_code: '110001' } },
              contact: { phone: '+919811122233' },
            },
          },
        ],
      },
    },
  });
  assert.strictEqual(initRes.context.action, 'on_init');
  assert.strictEqual(initRes.message.order.billing.name, 'Rahul Sharma');
  console.log('   ✓ ONDC on_init accepted billing and fulfillment delivery endpoints');

  // Step D: Confirm / Order Creation
  const confirmRes = await ondcService.handleConfirm({
    context: { ...baseContext, action: 'confirm' },
    message: {
      order: {
        provider: { id: 'dm_kirana_central_01' },
        items: [{ id: 'sku_atta_5kg', quantity: { count: 1 } }],
        billing: {
          name: 'Rahul Sharma',
          phone: '+919811122233',
          address: { city: 'New Delhi', area_code: '110001' },
        },
        fulfillments: [
          { id: 'ful_1', type: 'Delivery', end: { location: { gps: '28.6139,77.2090' }, contact: { phone: '+919811122233' } } },
        ],
        payment: {
          type: 'ON-ORDER',
          status: 'PAID',
          params: { transaction_id: 'upi_tx_998877', amount: '276.75', currency: 'INR' },
        },
      },
    },
  });
  assert.strictEqual(confirmRes.context.action, 'on_confirm');
  assert.strictEqual(confirmRes.message.order.state, 'Accepted');
  const createdOrderId = confirmRes.message.order.id;
  assert(createdOrderId.startsWith('ONDC-ORD-'), 'Order ID must have ONDC-ORD prefix');
  console.log(`   ✓ ONDC on_confirm created order: ${createdOrderId} (State: Accepted)`);

  // Step E: Status / Tracking
  const statusRes = ondcService.handleStatus({ ...baseContext, action: 'status' }, createdOrderId);
  assert.strictEqual(statusRes.context.action, 'on_status');
  assert.strictEqual(statusRes.message.order.state, 'In-Transit');
  console.log(`   ✓ ONDC on_status live tracking: ${statusRes.message.order.state}`);

  // Step F: Cancel
  const cancelRes = ondcService.handleCancel({ ...baseContext, action: 'cancel' }, createdOrderId, '002');
  assert.strictEqual(cancelRes.context.action, 'on_cancel');
  assert.strictEqual(cancelRes.message.order.state, 'Cancelled');
  console.log('   ✓ ONDC on_cancel processed cancellation cleanly.');

  // Step G: Catalog Sync
  const syncRes = await ondcService.syncCatalog('store_kirana_01');
  assert.strictEqual(syncRes.success, true);
  console.log(`   ✓ ONDC Catalog synchronization verified (${syncRes.itemCount} SKUs synced to BPP registry).`);

  // ─────────────────────────────────────────────────────────────────────────────
  // 5. WhatsAppMunimAgent Intent & Confirmation Forwarding (including JAMA_ENTRY)
  // ─────────────────────────────────────────────────────────────────────────────
  console.log('\n5️⃣ Testing WhatsAppMunimAgent Intent Forwarding (UDHAAR, JAMA, INSTANT_SALE)...');
  const munimRoutedEvents: any[] = [];
  const munimAgent = new WhatsAppMunimAgent(null as any, {
    route: async (evt: any) => { munimRoutedEvents.push(evt); },
  } as any);

  await munimAgent.processIncomingMessage('+919876500001', 'Sunil 1500 udhaar', 'msg_u1');
  await munimAgent.processIncomingMessage('+919876500001', 'Sunil ne 400 jama kiya cash', 'msg_j1');
  assert.strictEqual(munimRoutedEvents.length, 2, 'WhatsAppMunimAgent must emit BILL_PARSED for both UDHAAR_ENTRY and JAMA_ENTRY');
  assert.strictEqual(munimRoutedEvents[0].payload.intent, 'UDHAAR_ENTRY');
  assert.strictEqual(munimRoutedEvents[0].payload.requiresConfirmation, true);
  assert.strictEqual(munimRoutedEvents[1].payload.intent, 'JAMA_ENTRY');
  console.log('   ✓ WhatsAppMunimAgent forwards intent & requiresConfirmation for UDHAAR_ENTRY and JAMA_ENTRY');

  // ─────────────────────────────────────────────────────────────────────────────
  // 6. Maker-Checker Gating, HAAN/NAHI Replies & Intent-Aware Khata Ledger
  // ─────────────────────────────────────────────────────────────────────────────
  console.log('\n6️⃣ Testing Maker-Checker Confirmation & Intent-Aware Khata Ledger...');

  const createInMemoryPrisma = () => {
    const customersByPhone = new Map<string, any>();
    const customersById = new Map<string, any>();
    const sales: any[] = [];
    let custSeq = 1;
    let saleSeq = 1;

    const prisma: any = {
      _sales: sales,
      _customersByPhone: customersByPhone,
      customer: {
        findUnique: async ({ where }: any) => {
          if (where.phone) return customersByPhone.get(where.phone) ?? null;
          if (where.id) return customersById.get(where.id) ?? null;
          return null;
        },
        create: async ({ data }: any) => {
          const row = {
            id: `cust_${custSeq++}`,
            totalSales: 0,
            totalOrders: 0,
            averageOrderValue: 0,
            preferredMode: null,
            lastOrderAt: null,
            metadata: null,
            ...data,
          };
          customersByPhone.set(row.phone, row);
          customersById.set(row.id, row);
          return row;
        },
        update: async ({ where, data }: any) => {
          const existing = where.id ? customersById.get(where.id) : customersByPhone.get(where.phone);
          if (!existing) throw new Error('Customer not found');
          const updated = { ...existing };
          for (const [k, v] of Object.entries(data)) {
            if (v && typeof v === 'object' && 'increment' in (v as any)) {
              updated[k] = Number(updated[k] || 0) + Number((v as any).increment);
            } else {
              updated[k] = v;
            }
          }
          customersByPhone.set(updated.phone, updated);
          customersById.set(updated.id, updated);
          return updated;
        },
      },
      sale: {
        create: async ({ data }: any) => {
          const row = { id: `sale_${saleSeq++}`, ...data };
          sales.push(row);
          return row;
        },
        findFirst: async ({ where }: any) => {
          const conditions = where?.OR || [where];
          return sales.find((s) =>
            conditions.some((cond: any) => {
              if (cond.eventId && s.eventId === cond.eventId) return true;
              if (cond.metadata?.path && cond.metadata?.equals !== undefined) {
                const key = cond.metadata.path[0];
                return s.metadata?.[key] === cond.metadata.equals;
              }
              return false;
            })
          ) ?? null;
        },
      },
    };
    return prisma;
  };

  const khataPrisma = createInMemoryPrisma();
  const outboundMessages: any[] = [];
  const customerUpdatedEvents: any[] = [];
  const khataRouter = new EventRouter(new EventStore(undefined, { allowMemory: true }), 'memory');
  const khataBillParser = new BillParserAgent(khataPrisma, khataRouter);
  const khataCustomerAgent = new CustomerIntelligenceAgent(khataPrisma, khataRouter);

  khataRouter.getQueue('bill_parser')?.process(async (job) => { await khataBillParser.process(job); });
  khataRouter.getQueue('customer_intelligence')?.process(async (job) => { await khataCustomerAgent.process(job); });
  khataRouter.getQueue('whatsapp_sender')?.process(async (job) => { outboundMessages.push(job.data); });
  khataRouter.getQueue('reply_generator')?.process(async (job) => { customerUpdatedEvents.push(job.data); });

  const flushQueues = async () => {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };

  const merchantPhone = '+919876543211';

  // Step 6A: First high-value UDHAAR_ENTRY (₹1200) must be held, NOT written to Sale
  await khataRouter.route({
    type: EventType.WHATSAPP_MESSAGE_RECEIVED,
    source: EventSource.WHATSAPP,
    payload: { phone: merchantPhone, message: 'Sunil 1200 udhaar', message_id: 'wamid_u1' },
  });
  await flushQueues();

  assert.strictEqual(khataPrisma._sales.length, 0, 'Unconfirmed high-value UDHAAR must not create a Sale row');
  assert.strictEqual(outboundMessages.length, 1, 'Confirmation slip must be routed via OUTBOUND_MESSAGE_READY');
  assert(outboundMessages[0].payload.message.includes('PUSHTI KIJIYE'), 'Outbound message must contain confirmation slip');
  const firstProposalId = outboundMessages[0].metadata.proposalId;
  assert(firstProposalId, 'Confirmation metadata must carry proposalId');

  // Step 6B: Second high-value UDHAAR_ENTRY (₹800) while first is pending — both keyed by proposalId
  await khataRouter.route({
    type: EventType.WHATSAPP_MESSAGE_RECEIVED,
    source: EventSource.WHATSAPP,
    payload: { phone: merchantPhone, message: 'Sunil 800 udhaar', message_id: 'wamid_u2' },
  });
  await flushQueues();

  assert.strictEqual(khataPrisma._sales.length, 0, 'Second unconfirmed UDHAAR must also be held');
  assert.strictEqual(outboundMessages.length, 2);
  const secondProposalId = outboundMessages[1].metadata.proposalId;
  assert.notStrictEqual(firstProposalId, secondProposalId, 'Distinct proposals must have distinct proposalIds');

  // Step 6C: Reply "2" (cancel latest proposal = ₹800)
  await khataRouter.route({
    type: EventType.WHATSAPP_MESSAGE_RECEIVED,
    source: EventSource.WHATSAPP,
    payload: { phone: merchantPhone, message: '2', message_id: 'wamid_cancel' },
  });
  await flushQueues();

  assert.strictEqual(khataPrisma._sales.length, 0, 'Cancelling with "2" must not create a Sale row');
  assert.strictEqual(outboundMessages.length, 3, 'Cancellation notice must be sent');
  assert(outboundMessages[2].payload.message.includes('cancel'), 'Cancellation notice must confirm cancellation');

  // Step 6D: Reply "HAAN" (approves remaining first proposal = ₹1200)
  await khataRouter.route({
    type: EventType.WHATSAPP_MESSAGE_RECEIVED,
    source: EventSource.WHATSAPP,
    payload: { phone: merchantPhone, message: 'HAAN', message_id: 'wamid_approve' },
  });
  await flushQueues();

  assert.strictEqual(khataPrisma._sales.length, 1, 'Approving with HAAN must create credit ledger Sale row');
  assert.strictEqual(khataPrisma._sales[0].amount, 1200);
  const custAfterUdhaar = await khataPrisma.customer.findUnique({ where: { phone: merchantPhone } });
  assert.strictEqual(custAfterUdhaar.metadata.creditBalance, 1200, 'UDHAAR_ENTRY must increment creditBalance');
  assert.strictEqual(custAfterUdhaar.totalSales, 0, 'UDHAAR_ENTRY must not inflate totalSales');
  assert.strictEqual(custAfterUdhaar.totalOrders, 0, 'UDHAAR_ENTRY must not inflate totalOrders');

  // Step 6E: JAMA_ENTRY partial settlement (₹500) -> creditBalance becomes ₹700
  await khataRouter.route({
    type: EventType.WHATSAPP_MESSAGE_RECEIVED,
    source: EventSource.WHATSAPP,
    payload: { phone: merchantPhone, message: 'Sunil ne 500 jama kiya cash', message_id: 'wamid_j1' },
  });
  await flushQueues();

  const custAfterPartialJama = await khataPrisma.customer.findUnique({ where: { phone: merchantPhone } });
  assert.strictEqual(custAfterPartialJama.metadata.creditBalance, 700, 'JAMA_ENTRY must decrement creditBalance');
  assert.strictEqual(custAfterPartialJama.totalSales, 0, 'JAMA_ENTRY must not inflate totalSales');

  // Step 6F: JAMA_ENTRY overpayment (₹1000 > ₹700) -> clamps creditBalance at 0, records full settlement in metadata
  await khataRouter.route({
    type: EventType.WHATSAPP_MESSAGE_RECEIVED,
    source: EventSource.WHATSAPP,
    payload: { phone: merchantPhone, message: 'Sunil ne 1000 jama kiya upi', message_id: 'wamid_j2' },
  });
  await flushQueues();

  const custAfterOverJama = await khataPrisma.customer.findUnique({ where: { phone: merchantPhone } });
  assert.strictEqual(custAfterOverJama.metadata.creditBalance, 0, 'Overpayment JAMA_ENTRY must clamp creditBalance at 0');
  const lastJamaSale = khataPrisma._sales[khataPrisma._sales.length - 1];
  assert.strictEqual(lastJamaSale.metadata.settlementAmount, 1000, 'Full settlement amount must be recorded in Sale.metadata');
  assert.strictEqual(lastJamaSale.metadata.overpayment, 300, 'Overpayment delta must be recorded in Sale.metadata');

  // Step 6G: INSTANT_SALE continues to increment totalSales & totalOrders and emit CUSTOMER_UPDATED
  const prevCustomerUpdates = customerUpdatedEvents.length;
  await khataRouter.route({
    type: EventType.WHATSAPP_MESSAGE_RECEIVED,
    source: EventSource.WHATSAPP,
    payload: { phone: merchantPhone, message: 'PhonePe se 350 online mila', message_id: 'wamid_sale1' },
  });
  await flushQueues();

  const custAfterSale = await khataPrisma.customer.findUnique({ where: { phone: merchantPhone } });
  assert.strictEqual(custAfterSale.totalSales, 350, 'INSTANT_SALE must increment totalSales');
  assert.strictEqual(custAfterSale.totalOrders, 1, 'INSTANT_SALE must increment totalOrders');
  assert(customerUpdatedEvents.length > prevCustomerUpdates, 'INSTANT_SALE must emit CUSTOMER_UPDATED');
  await khataRouter.close();
  console.log('   ✓ Maker-checker hold, multi-proposal HAAN/NAHI replies, UDHAAR/JAMA 0-clamping, and INSTANT_SALE verified');

  // ─────────────────────────────────────────────────────────────────────────────
  // 7. Single-Write Idempotent ONDC handleConfirm with Attached EventRouter
  // ─────────────────────────────────────────────────────────────────────────────
  console.log('\n7️⃣ Testing Single-Write Idempotent ONDC handleConfirm with Attached EventRouter...');
  const ondcPrisma = createInMemoryPrisma();
  const ondcRouter = new EventRouter(new EventStore(undefined, { allowMemory: true }), 'memory');
  const ondcCustomerAgent = new CustomerIntelligenceAgent(ondcPrisma, ondcRouter);
  const capturedSaleAddEvents: any[] = [];

  ondcRouter.getQueue('customer_intelligence')?.process(async (job) => {
    capturedSaleAddEvents.push(job.data);
    await ondcCustomerAgent.process(job);
  });

  const ondcWithRouter = new OndcService(ondcPrisma, ondcRouter);
  const ondcConfirmPayload = {
    context: { ...baseContext, action: 'confirm' as const },
    message: {
      order: {
        id: 'ONDC-ORD-IDEMPOTENT-001',
        provider: { id: 'dm_kirana_central_01' },
        items: [{ id: 'sku_atta_5kg', quantity: { count: 1 } }],
        billing: {
          name: 'Rahul Sharma',
          phone: '+919811122299',
          address: { city: 'New Delhi', area_code: '110001' },
        },
        fulfillments: [
          { id: 'ful_1', type: 'Delivery', end: { location: { gps: '28.6139,77.2090' }, contact: { phone: '+919811122299' } } },
        ],
        payment: {
          type: 'ON-ORDER' as const,
          status: 'PAID' as const,
          params: { transaction_id: 'upi_tx_998877', amount: '276.75', currency: 'INR' },
        },
      },
    },
  };

  await ondcWithRouter.handleConfirm(ondcConfirmPayload);
  await flushQueues();

  assert.strictEqual(ondcPrisma._sales.length, 1, 'ONDC handleConfirm with EventRouter must write exactly ONE Sale row');
  assert.strictEqual(ondcPrisma._sales[0].source, 'ONDC');
  assert.strictEqual(ondcPrisma._sales[0].metadata.ondc_order_id, 'ONDC-ORD-IDEMPOTENT-001');
  const ondcBuyer = await ondcPrisma.customer.findUnique({ where: { phone: '+919811122299' } });
  assert.strictEqual(ondcBuyer.totalOrders, 1, 'ONDC customer totalOrders must be incremented once');
  const recordedAmount = ondcBuyer.totalSales;

  // Replay 1: Duplicate handleConfirm with same order.id
  await ondcWithRouter.handleConfirm(ondcConfirmPayload);
  await flushQueues();

  // Replay 2: Exact same SALE_ADD event re-processed by CustomerIntelligenceAgent
  await ondcCustomerAgent.process({ id: 'replay_job', data: capturedSaleAddEvents[0] } as any);

  assert.strictEqual(ondcPrisma._sales.length, 1, 'Replayed ONDC confirm / SALE_ADD must not insert duplicate Sale rows');
  const ondcBuyerAfterReplay = await ondcPrisma.customer.findUnique({ where: { phone: '+919811122299' } });
  assert.strictEqual(ondcBuyerAfterReplay.totalOrders, 1, 'Replays must not double-count totalOrders');
  assert.strictEqual(ondcBuyerAfterReplay.totalSales, recordedAmount, 'Replays must not double-count totalSales');
  await ondcRouter.close();
  console.log('   ✓ ONDC handleConfirm with EventRouter writes once and is idempotent on retries/replays');

  // ─────────────────────────────────────────────────────────────────────────────
  // 8. ONDC -> n8n Delivery Ops Webhook Signing & Non-Blocking Retries
  // ─────────────────────────────────────────────────────────────────────────────
  console.log('\n8️⃣ Testing ONDC -> n8n Delivery Ops Webhook Signing & Non-Blocking Retries...');
  const webhookPayload = buildOndcDeliveryWebhookPayload({
    shopId: 'dm_kirana_central_01',
    orderId: 'ONDC-ORD-IDEMPOTENT-001',
    action: 'confirm',
    orderState: 'Accepted',
    transactionId: 'txn_ondc_2026_001',
    fulfillmentState: 'Order-Accepted',
    amount: '276.75',
  });
  assert.strictEqual(webhookPayload.source, 'ondc');
  assert.strictEqual(webhookPayload.delivery_status, 'ONDC Synced');
  assert.strictEqual(webhookPayload.raw_status, 'order_confirmed');
  const sig = signDeliveryWebhookPayload(webhookPayload, 'test-webhook-secret');
  assert(sig.startsWith('sha256='), 'Signature must use sha256= prefix');

  let attempts = 0;
  const retrySucceeded = await emitOndcDeliveryWebhook(
    {
      shopId: 'dm_kirana_central_01',
      orderId: 'ONDC-ORD-IDEMPOTENT-001',
      action: 'status',
      orderState: 'In-Transit',
    },
    {
      webhookUrl: 'https://n8n.example.com/webhook/delivery-ops',
      webhookSecret: 'test-webhook-secret',
      maxRetries: 1,
      retryDelayMs: 0,
      postFn: async (_url, _body, headers) => {
        attempts += 1;
        assert(headers['X-DukaanMitra-Signature'].startsWith('sha256='));
        assert.strictEqual(headers['X-DukaanMitra-Shop-Id'], 'dm_kirana_central_01');
        if (attempts === 1) throw new Error('Simulated timeout');
        return { status: 200 };
      },
    }
  );
  assert.strictEqual(retrySucceeded, true, 'Webhook should succeed on retry');
  assert.strictEqual(attempts, 2, 'Webhook should retry once after transient failure');

  const nonBlockingFailure = await emitOndcDeliveryWebhook(
    {
      shopId: 'dm_kirana_central_01',
      orderId: 'ONDC-ORD-IDEMPOTENT-001',
      action: 'confirm',
      orderState: 'Accepted',
    },
    {
      webhookUrl: 'https://n8n.example.com/webhook/delivery-ops',
      webhookSecret: 'test-webhook-secret',
      maxRetries: 1,
      retryDelayMs: 0,
      postFn: async () => {
        throw new Error('Permanent outage');
      },
    }
  );
  assert.strictEqual(nonBlockingFailure, false, 'Permanent failure must return false without throwing');
  console.log('   ✓ ONDC n8n webhook signing, retry, and non-blocking error handling verified');

  console.log('\n🎉 ALL ONDC INTEGRATION & WHATSAPP MUNIM BILLING TESTS PASSED 100% SUCCESSFULLY!\n');
}

runTestSuite().catch((err) => {
  console.error('❌ Test suite failed:', err);
  process.exit(1);
});
