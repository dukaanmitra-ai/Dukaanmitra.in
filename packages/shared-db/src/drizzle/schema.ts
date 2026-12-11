import { relations } from 'drizzle-orm';
import {
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  doublePrecision,
  varchar,
} from 'drizzle-orm/pg-core';

// =============================================================================
// @dukaanmitra/shared-db — Unified PostgreSQL Drizzle Schema
// Canonical merchant, customer, product, and ledger entities shared with
// apps/dukaanmitra-in-app and aligned with packages/shared-db/prisma/schema.prisma.
// =============================================================================

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(), // Firebase Auth UID
  email: text('email').notNull(),
  role: varchar('role', { length: 32 }).default('owner').notNull(),
  status: varchar('status', { length: 32 }).default('active').notNull(),
  shopId: text('shop_id'),
  sessionRevokedAt: timestamp('session_revoked_at'),
  createdAt: timestamp('created_at').defaultNow(),
});

export const customers = pgTable('customers', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id).notNull(),
  shopId: text('shop_id'),
  name: text('name').notNull(),
  phone: text('phone').notNull(),
  balance: doublePrecision('balance').default(0).notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const transactions = pgTable('transactions', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id).notNull(),
  shopId: text('shop_id'),
  customerId: integer('customer_id').references(() => customers.id).notNull(),
  customerName: text('customer_name').notNull(),
  amount: doublePrecision('amount').notNull(),
  type: varchar('type', { length: 20 }).notNull(), // 'credit' | 'payment'
  product: text('product'),
  quantity: text('quantity'),
  date: text('date').notNull(),
  notes: text('notes'),
  idempotencyKey: text('idempotency_key').unique(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const products = pgTable('products', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id).notNull(),
  shopId: text('shop_id'),
  name: text('name').notNull(),
  stock: doublePrecision('stock').default(0).notNull(),
  unit: text('unit').notNull(),
  price: doublePrecision('price').default(0).notNull(),
  costPrice: doublePrecision('cost_price').default(0).notNull(),
  lowStockThreshold: doublePrecision('low_stock_threshold').default(10).notNull(),
  barcode: text('barcode'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const stockTransactions = pgTable('stock_transactions', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id).notNull(),
  shopId: text('shop_id'),
  productId: integer('product_id').references(() => products.id).notNull(),
  productName: text('product_name').notNull(),
  quantity: doublePrecision('quantity').notNull(),
  type: varchar('type', { length: 20 }).notNull(), // 'in' | 'out'
  date: text('date').notNull(),
  notes: text('notes'),
  createdAt: timestamp('created_at').defaultNow(),
});

export const marketResearch = pgTable('market_research', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id),
  userHash: text('user_hash'),
  customerHash: text('customer_hash'),
  demoId: text('demo_id'),
  actionType: text('action_type').notNull(),
  inputData: text('input_data'),
  metadata: text('metadata'),
  createdAt: timestamp('created_at').defaultNow(),
});

export const userLogs = pgTable('user_logs', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id).notNull(),
  eventType: varchar('event_type', { length: 50 }).notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  metadata: text('metadata'),
  createdAt: timestamp('created_at').defaultNow(),
});

export const aiCache = pgTable('ai_cache', {
  id: serial('id').primaryKey(),
  promptHash: text('prompt_hash').notNull().unique(),
  response: text('response').notNull(),
  type: varchar('type', { length: 20 }).notNull(),
  hitCount: integer('hit_count').default(0).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const userSettings = pgTable('user_settings', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id).notNull().unique(),
  shopId: text('shop_id'),
  businessName: text('business_name').notNull(),
  phone: text('phone').notNull(),
  address: text('address'),
  category: text('category'),
  description: text('description'),
  gstNumber: text('gst_number'),
  mapsLink: text('maps_link'),
  munimStyle: text('munim_style'),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const potentialCustomers = pgTable('potential_customers', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id).notNull(),
  name: text('name').notNull(),
  phone: text('phone').notNull(),
  email: text('email'),
  source: text('source').default('contacts'),
  createdAt: timestamp('created_at').defaultNow(),
});

export const usersRelations = relations(users, ({ many, one }) => ({
  customers: many(customers),
  transactions: many(transactions),
  products: many(products),
  stockTransactions: many(stockTransactions),
  marketResearch: many(marketResearch),
  userLogs: many(userLogs),
  settings: one(userSettings),
}));
