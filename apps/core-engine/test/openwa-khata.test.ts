import assert from 'assert';
import { OpenWABridge } from '../src/channels/whatsapp/openwa.bridge';
import { WhatsAppMunimAgent } from '../src/core/agents/whatsapp-munim.agent';

interface MockCustomer {
  id: string;
  phone: string;
  name: string | null;
  udhaarBalance: number;
  totalSales: number;
  totalOrders: number;
  lastOrderAt: Date | null;
  preferredMode: string | null;
  averageOrderValue: number;
}

interface MockSale {
  id: string;
  customerId: string | null;
  amount: number;
  mode: string;
  source: string;
  confidence?: number;
  metadata?: any;
  createdAt: Date;
}

function createInMemoryPrisma() {
  const customers: MockCustomer[] = [];
  const sales: MockSale[] = [];

  const txClient: any = {
    customer: {
      findFirst: async ({ where }: any) => {
        const target = where?.name?.equals?.toLowerCase?.();
        if (!target) return null;
        return customers.find((c) => (c.name || '').toLowerCase() === target) || null;
      },
      findUnique: async ({ where }: any) => {
        if (where?.phone) {
          return customers.find((c) => c.phone === where.phone) || null;
        }
        if (where?.id) {
          return customers.find((c) => c.id === where.id) || null;
        }
        return null;
      },
      findMany: async ({ where }: any) => {
        let result = [...customers];
        if (where?.udhaarBalance?.gt !== undefined) {
          result = result.filter((c) => c.udhaarBalance > where.udhaarBalance.gt);
        }
        return result;
      },
      create: async ({ data }: any) => {
        const created: MockCustomer = {
          id: `cust_${customers.length + 1}`,
          phone: data.phone,
          name: data.name ?? null,
          udhaarBalance: data.udhaarBalance ?? 0,
          totalSales: data.totalSales ?? 0,
          totalOrders: data.totalOrders ?? 0,
          lastOrderAt: data.lastOrderAt ?? null,
          preferredMode: data.preferredMode ?? null,
          averageOrderValue: data.averageOrderValue ?? 0,
        };
        customers.push(created);
        return created;
      },
      update: async ({ where, data }: any) => {
        const found = customers.find((c) => c.id === where.id);
        if (!found) throw new Error('Customer not found');
        if (data.name !== undefined) found.name = data.name;
        if (data.udhaarBalance?.increment !== undefined) {
          found.udhaarBalance += data.udhaarBalance.increment;
        }
        if (data.udhaarBalance?.decrement !== undefined) {
          found.udhaarBalance -= data.udhaarBalance.decrement;
        }
        if (data.totalSales?.increment !== undefined) {
          found.totalSales += data.totalSales.increment;
        }
        if (data.totalOrders?.increment !== undefined) {
          found.totalOrders += data.totalOrders.increment;
        }
        if (data.lastOrderAt !== undefined) found.lastOrderAt = data.lastOrderAt;
        if (data.preferredMode !== undefined) found.preferredMode = data.preferredMode;
        return { ...found };
      },
    },
    sale: {
      create: async ({ data }: any) => {
        const created: MockSale = {
          id: `sale_${sales.length + 1}`,
          customerId: data.customerId ?? null,
          amount: data.amount,
          mode: data.mode,
          source: data.source,
          confidence: data.confidence,
          metadata: data.metadata,
          createdAt: new Date(),
        };
        sales.push(created);
        return created;
      },
      findMany: async ({ where }: any) => {
        let result = [...sales];
        if (where?.createdAt?.gte) {
          result = result.filter((s) => s.createdAt >= where.createdAt.gte);
        }
        return result;
      },
    },
    $transaction: async (fn: (tx: any) => Promise<any>) => fn(txClient),
  };

  return { prisma: txClient, customers, sales };
}

async function runTests() {
  console.log('🧪 Running OpenWA + WhatsAppMunimAgent PostgreSQL Persistence Tests...\n');

  const { prisma, customers, sales } = createInMemoryPrisma();
  const routedEvents: any[] = [];
  const mockRouter: any = {
    route: async (evt: any) => {
      routedEvents.push(evt);
    },
  };

  const bridge = new OpenWABridge(prisma, mockRouter);
  const sentMessages: { to: string; text: string }[] = [];
  bridge.sendText = async (to: string, text: string) => {
    sentMessages.push({ to, text });
    return true;
  };

  // 1. Udhaar entry: "Rahul 500 udhaar chini"
  const udhaarRes = await bridge.handleWebhook({
    event: 'message',
    session: 'default',
    payload: {
      id: 'msg_udhaar_1',
      from: '919999900001@c.us',
      to: 'shop@c.us',
      body: 'Rahul 500 udhaar chini',
      type: 'chat',
      sender: { pushname: 'Merchant' },
    },
  });

  assert.strictEqual(udhaarRes.handled, true);
  assert.strictEqual(customers.length, 1);
  assert.strictEqual(customers[0].name, 'Rahul');
  assert.strictEqual(customers[0].udhaarBalance, 500);
  assert.strictEqual(customers[0].totalSales, 500);
  assert.strictEqual(sales.length, 1);
  assert.strictEqual(sales[0].mode, 'UDHAAR');
  assert.strictEqual(routedEvents.length, 1);
  assert(udhaarRes.reply?.includes('500'), 'Udhaar reply should contain ₹500');
  console.log('  ✓ "Rahul 500 udhaar chini" persisted to PostgreSQL (udhaarBalance = 500)');

  // 2. Jama entry: "Rahul 200 jama"
  const jamaRes = await bridge.handleWebhook({
    event: 'message',
    session: 'default',
    payload: {
      id: 'msg_jama_1',
      from: '919999900001@c.us',
      to: 'shop@c.us',
      body: 'Rahul 200 jama',
      type: 'chat',
      sender: { pushname: 'Merchant' },
    },
  });

  assert.strictEqual(jamaRes.handled, true);
  assert.strictEqual(customers.length, 1, 'Should update existing Rahul customer');
  assert.strictEqual(customers[0].udhaarBalance, 300, 'udhaarBalance must be 500 - 200 = 300');
  assert.strictEqual(customers[0].totalSales, 500, 'Jama payment must NOT inflate totalSales');
  assert.strictEqual(sales.length, 2);
  assert(jamaRes.reply?.includes('300'), 'Jama reply should show remaining balance ₹300');
  console.log('  ✓ "Rahul 200 jama" persisted to PostgreSQL (udhaarBalance = 300, totalSales unchanged = 500)');

  // 3. Balance inquiry: "Rahul ka hisab batao"
  const balanceRes = await bridge.handleWebhook({
    event: 'message',
    session: 'default',
    payload: {
      id: 'msg_bal_1',
      from: '919999900001@c.us',
      to: 'shop@c.us',
      body: 'Rahul ka hisab batao',
      type: 'chat',
      sender: { pushname: 'Merchant' },
    },
  });

  assert.strictEqual(balanceRes.handled, true);
  assert(balanceRes.reply?.includes('₹300'), `Expected live balance ₹300, got: ${balanceRes.reply}`);
  console.log('  ✓ "Rahul ka hisab batao" returned live balance ₹300 from PostgreSQL');

  // 4. Daily summary: "Aaj ka hisab"
  const summaryRes = await bridge.handleWebhook({
    event: 'message',
    session: 'default',
    payload: {
      id: 'msg_sum_1',
      from: '919999900001@c.us',
      to: 'shop@c.us',
      body: 'Aaj ka hisab',
      type: 'chat',
      sender: { pushname: 'Merchant' },
    },
  });

  assert.strictEqual(summaryRes.handled, true);
  assert(summaryRes.reply?.includes('₹500'), 'Daily summary should show ₹500 credit issued');
  assert(summaryRes.reply?.includes('₹200'), 'Daily summary should show ₹200 jama collected');
  assert(summaryRes.reply?.includes('₹300'), 'Daily summary should show ₹300 pending udhaar');
  console.log('  ✓ "Aaj ka hisab" returned separated credit (₹500), jama (₹200), and pending udhaar (₹300)');

  // 5. DB failure guardrail: never confirm if persistence throws
  const failingPrisma: any = {
    $transaction: async () => {
      throw new Error('DB connection lost');
    },
  };
  const failingBridge = new OpenWABridge(failingPrisma, mockRouter);
  let failingSent = '';
  failingBridge.sendText = async (_to: string, text: string) => {
    failingSent = text;
    return true;
  };

  const failRes = await failingBridge.handleWebhook({
    event: 'message',
    session: 'default',
    payload: {
      id: 'msg_fail_1',
      from: '919999900001@c.us',
      to: 'shop@c.us',
      body: 'Mohan 400 udhaar',
      type: 'chat',
      sender: { pushname: 'Merchant' },
    },
  });

  assert.strictEqual(failRes.handled, true);
  assert(!failingSent.includes('Khata Entry Recorded'), 'Must NOT confirm khata entry when DB write fails');
  console.log('  ✓ DB write failure prevented false Khata confirmation reply');

  // Direct agent check
  const agent = new WhatsAppMunimAgent(prisma, mockRouter);
  const directCheck = await agent.processIncomingMessage('919999900001', 'Rahul ka hisab batao', 'msg_direct');
  assert.strictEqual(directCheck.balance, 300);

  console.log('\n🎉 ALL OPENWA KHATA PERSISTENCE TESTS PASSED!\n');
}

runTests().catch((err) => {
  console.error('❌ OpenWA Khata test failed:', err);
  process.exit(1);
});
