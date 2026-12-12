import { z } from 'zod';

export enum EventType {
  WHATSAPP_MESSAGE_RECEIVED = 'WHATSAPP_MESSAGE_RECEIVED',
  BILL_PARSED = 'BILL_PARSED',
  CUSTOMER_UPDATED = 'CUSTOMER_UPDATED',
  OUTBOUND_MESSAGE_READY = 'OUTBOUND_MESSAGE_READY',
  SALE_ADD = 'SALE_ADD',

  // Multi-modal capture channels — voice, photo, OCR, object detection.
  // These are internal agents (in-process workers), NOT MCP servers.
  VOICE_TRANSCRIBED = 'VOICE_TRANSCRIBED',
  MEDIA_RECEIVED = 'MEDIA_RECEIVED',
  OCR_COMPLETED = 'OCR_COMPLETED',
  DETECTION_COMPLETED = 'DETECTION_COMPLETED',

  // Inventory & business management
  INVENTORY_INTENT = 'INVENTORY_INTENT',
  STOCK_MOVED = 'STOCK_MOVED',

  // Onboarding (UPI-simple) & store knowledge base
  ONBOARD_START = 'ONBOARD_START',
  STORE_ONBOARDED = 'STORE_ONBOARDED',
  KNOWLEDGE_CAPTURED = 'KNOWLEDGE_CAPTURED',

  // Canonical Approvals & n8n Workflow Loops
  HINGLISH_KHATA_PARSED = 'HINGLISH_KHATA_PARSED',

  // n8n Event Bridge & Self-Recursive Governance
  N8N_WEBHOOK_DISPATCH = 'N8N_WEBHOOK_DISPATCH',
  N8N_CALLBACK_RECEIVED = 'N8N_CALLBACK_RECEIVED',
  WORKFLOW_TRIGGERED = 'WORKFLOW_TRIGGERED',
  LEDGER_PROPOSAL_APPROVED = 'LEDGER_PROPOSAL_APPROVED',
  MRR_FORECAST_VARIANCE = 'MRR_FORECAST_VARIANCE',
  CIRCUIT_BREAKER_TRIPPED = 'CIRCUIT_BREAKER_TRIPPED',

  // Automated n8n workflow & human-in-the-loop approval events
  KHATA_PARSED = 'KHATA_PARSED',
  MERCHANT_ONBOARDING_HANDOFF = 'MERCHANT_ONBOARDING_HANDOFF',
  DELIVERY_STATUS_UPDATED = 'DELIVERY_STATUS_UPDATED',
  MRR_REPORT_REQUESTED = 'MRR_REPORT_REQUESTED',
  MRR_REPORT_SCHEDULED = 'MRR_REPORT_SCHEDULED',
  APPROVAL_CREATED = 'APPROVAL_CREATED',
  APPROVAL_APPROVED = 'APPROVAL_APPROVED',
  APPROVAL_REJECTED = 'APPROVAL_REJECTED',
  APPROVAL_REQUIRED = 'APPROVAL_REQUIRED',
  APPROVAL_RESOLVED = 'APPROVAL_RESOLVED',
}

export enum EventSource {
  APP = 'APP',
  WHATSAPP = 'WHATSAPP',
  POS = 'POS',
  VOICE = 'VOICE',
  SYSTEM = 'SYSTEM',
  STUDIO_OS = 'STUDIO_OS',
  DESKTOP = 'DESKTOP',
  ANDROID = 'ANDROID',
  CONSUMER_APP = 'CONSUMER_APP',
  AI_SERVICES = 'AI_SERVICES',
  N8N = 'N8N',
}

export enum EventStatus {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
}

export const ExecutionGuardContextSchema = z.object({
  correlationId: z.string(),
  causationId: z.string().optional(),
  depth: z.number().int().min(0).default(0),
  maxDepth: z.number().int().min(1).max(10).default(5),
  visitedNodes: z.array(z.string()).default([]),
  remainingBudgetUsd: z.number().min(0).optional(),
});

export type EventGuardContext = z.input<typeof ExecutionGuardContextSchema>;

export type RbacRole = 'super_admin' | 'sales_rep' | 'delivery_lead' | 'finance' | 'client';

export const RecursiveTraceMetadataSchema = z.object({
  correlationId: z.string().optional(),
  recursionDepth: z.number().int().min(0).default(0).optional(),
  visitedNodes: z.array(z.string()).default([]).optional(),
  workflowNode: z.string().optional(),
  tenantId: z.string().optional(),
  role: z.string().optional(),
  maxDepth: z.number().int().min(1).optional(),
}).catchall(z.any());

export type RecursiveTraceMetadata = z.infer<typeof RecursiveTraceMetadataSchema>;

export const BaseEventSchema = z.object({
  id: z.string().optional(),
  idempotencyKey: z.string().min(1).optional(),
  type: z.nativeEnum(EventType),
  source: z.nativeEnum(EventSource),
  payload: z.record(z.any()),
  metadata: RecursiveTraceMetadataSchema.optional(),
  guardContext: ExecutionGuardContextSchema.optional(),
  status: z.nativeEnum(EventStatus).default(EventStatus.PENDING),
  actorId: z.string().optional(),
  actorRole: z.string().optional(),
  createdAt: z.date().optional(),
});

export type BaseEvent = z.input<typeof BaseEventSchema>;

export const WhatsAppMessageReceivedSchema = BaseEventSchema.extend({
  type: z.literal(EventType.WHATSAPP_MESSAGE_RECEIVED),
  payload: z.object({
    phone: z.string(),
    message: z.string(),
    image: z.string().optional(),
    message_id: z.string(),
  }),
});

export type WhatsAppMessageReceived = z.infer<typeof WhatsAppMessageReceivedSchema>;

export const BillParsedSchema = BaseEventSchema.extend({
  type: z.literal(EventType.BILL_PARSED),
  payload: z.object({
    amount: z.number(),
    mode: z.string(),
    confidence: z.number(),
    phone: z.string(),
    originalMessageId: z.string().optional(),
    intent: z.enum(['UDHAAR_ENTRY', 'JAMA_ENTRY', 'INSTANT_SALE', 'BALANCE_INQUIRY', 'DAILY_SUMMARY', 'UNKNOWN']).optional(),
    customerName: z.string().optional(),
    requiresConfirmation: z.boolean().optional(),
  }),
});

export type BillParsed = z.infer<typeof BillParsedSchema>;

export const CustomerUpdatedSchema = BaseEventSchema.extend({
  type: z.literal(EventType.CUSTOMER_UPDATED),
  payload: z.object({
    customerId: z.string(),
    phone: z.string(),
    totalSales: z.number(),
    totalOrders: z.number(),
    lastOrderAt: z.date(),
  }),
});

export type CustomerUpdated = z.infer<typeof CustomerUpdatedSchema>;

export const OutboundMessageReadySchema = BaseEventSchema.extend({
  type: z.literal(EventType.OUTBOUND_MESSAGE_READY),
  payload: z.object({
    phone: z.string(),
    message: z.string(),
    confidence: z.number().optional(),
  }),
});

export type OutboundMessageReady = z.infer<typeof OutboundMessageReadySchema>;

export const SaleAddSchema = BaseEventSchema.extend({
  type: z.literal(EventType.SALE_ADD),
  payload: z.object({
    amount: z.number(),
    mode: z.string(),
    phone: z.string().optional(),
    confidence: z.number().optional(),
    storeId: z.string().optional(),
    source: z.string().optional(),
    orderId: z.string().optional(),
    transactionId: z.string().optional(),
    buyerName: z.string().optional(),
    items: z.array(z.any()).optional(),
  }),
});

export type SaleAdd = z.infer<typeof SaleAddSchema>;

// ─── Multi-modal capture events (voice / photo / OCR / detection) ────────────

export const VoiceTranscribedSchema = BaseEventSchema.extend({
  type: z.literal(EventType.VOICE_TRANSCRIBED),
  payload: z.object({
    phone: z.string(),
    transcript: z.string(),           // STT output (Hindi / Hinglish / English)
    language: z.string().optional(),
    durationSec: z.number().optional(),
    sttConfidence: z.number().optional(),
    assetId: z.string().optional(),
  }),
});
export type VoiceTranscribed = z.infer<typeof VoiceTranscribedSchema>;

export const MediaReceivedSchema = BaseEventSchema.extend({
  type: z.literal(EventType.MEDIA_RECEIVED),
  payload: z.object({
    phone: z.string().optional(),
    storeId: z.string().optional(),
    kind: z.enum(['image', 'audio', 'video']),
    url: z.string(),
    mimeType: z.string().optional(),
    message_id: z.string().optional(),
  }),
});
export type MediaReceived = z.infer<typeof MediaReceivedSchema>;

export const OcrCompletedSchema = BaseEventSchema.extend({
  type: z.literal(EventType.OCR_COMPLETED),
  payload: z.object({
    assetId: z.string(),
    ocrText: z.string(),
    docType: z.enum(['bill', 'purchase_invoice', 'price_tag', 'shelf_label', 'note', 'unknown']),
    lineItems: z.array(z.object({
      name: z.string(),
      quantity: z.number().optional(),
      unitPrice: z.number().optional(),
      lineTotal: z.number().optional(),
      confidence: z.number().optional(),
    })).optional(),
    total: z.number().optional(),
    vendor: z.string().optional(),
    confidence: z.number(),
  }),
});
export type OcrCompleted = z.infer<typeof OcrCompletedSchema>;

export const DetectionCompletedSchema = BaseEventSchema.extend({
  type: z.literal(EventType.DETECTION_COMPLETED),
  payload: z.object({
    assetId: z.string(),
    detections: z.array(z.object({
      label: z.string(),               // e.g. "maggi-packet", "shelf", "person"
      box: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
      confidence: z.number(),
      matchedSku: z.string().optional(), // resolved against store catalog
      count: z.number().optional(),
    })),
    scene: z.string().optional(),        // e.g. "shelf", "counter", "stock_room"
    confidence: z.number(),
  }),
});
export type DetectionCompleted = z.infer<typeof DetectionCompletedSchema>;

// ─── Inventory & business management events ──────────────────────────────────

export const InventoryIntentSchema = BaseEventSchema.extend({
  type: z.literal(EventType.INVENTORY_INTENT),
  payload: z.object({
    storeId: z.string(),
    intent: z.enum([
      'ADD_PRODUCT', 'EDIT_PRICE', 'EDIT_PRODUCT', 'STOCK_IN', 'STOCK_OUT',
      'ADJUST_STOCK', 'ARCHIVE_PRODUCT', 'STOCK_QUERY', 'LOW_STOCK_QUERY',
    ]),
    sku: z.string().optional(),
    productId: z.string().optional(),
    name: z.string().optional(),
    quantity: z.number().optional(),
    price: z.number().optional(),
    fields: z.record(z.any()).optional(),  // arbitrary edit patch
    source: z.enum(['VOICE', 'PHOTO', 'OCR', 'APP', 'WHATSAPP', 'CHAT']).default('CHAT'),
    confidence: z.number().optional(),
    rawText: z.string().optional(),
  }),
});
export type InventoryIntent = z.infer<typeof InventoryIntentSchema>;

export const StockMovedSchema = BaseEventSchema.extend({
  type: z.literal(EventType.STOCK_MOVED),
  payload: z.object({
    storeId: z.string(),
    productId: z.string(),
    sku: z.string(),
    name: z.string(),
    movementType: z.string(),
    delta: z.number(),
    balance: z.number(),
    lowStock: z.boolean(),
    source: z.string(),
    confidence: z.number().optional(),
  }),
});
export type StockMoved = z.infer<typeof StockMovedSchema>;

// ─── Onboarding & knowledge events ───────────────────────────────────────────

export const OnboardStartSchema = BaseEventSchema.extend({
  type: z.literal(EventType.ONBOARD_START),
  payload: z.object({
    phone: z.string(),
    storeName: z.string().optional(),
    templateKey: z.string().optional(),   // skip picker if merchant already said it
  }),
});
export type OnboardStart = z.infer<typeof OnboardStartSchema>;

export const StoreOnboardedSchema = BaseEventSchema.extend({
  type: z.literal(EventType.STORE_ONBOARDED),
  payload: z.object({
    storeId: z.string(),
    phone: z.string(),
    storeName: z.string(),
    templateKey: z.string(),
    productsSeeded: z.number().optional(),
  }),
});
export type StoreOnboarded = z.infer<typeof StoreOnboardedSchema>;

export const KnowledgeCapturedSchema = BaseEventSchema.extend({
  type: z.literal(EventType.KNOWLEDGE_CAPTURED),
  payload: z.object({
    storeId: z.string(),
    kind: z.enum(['policy', 'price_note', 'customer_pref', 'supplier', 'faq', 'transcript', 'recipe', 'other']),
    title: z.string(),
    content: z.string(),
    tags: z.array(z.string()).optional(),
    source: z.enum(['MANUAL', 'VOICE', 'OCR', 'CHAT', 'IMPORT']).default('CHAT'),
  }),
});
export type KnowledgeCaptured = z.infer<typeof KnowledgeCapturedSchema>;

// ─── Automated n8n workflow & approval events ───────────────────────────────

export const KhataParsedSchema = BaseEventSchema.extend({
  type: z.literal(EventType.KHATA_PARSED),
  payload: z.object({
    shopId: z.string(),
    entryId: z.string(),
    customerPhone: z.string(),
    customerName: z.string().optional(),
    amount: z.number(),
    entryType: z.enum(['credit', 'payment']).optional(),
    item: z.string().optional(),
    rawText: z.string().optional(),
    confidence: z.number().optional(),
    requiresApproval: z.boolean().optional(),
  }),
});
export type KhataParsed = z.infer<typeof KhataParsedSchema>;

export const MerchantOnboardingHandoffSchema = BaseEventSchema.extend({
  type: z.literal(EventType.MERCHANT_ONBOARDING_HANDOFF),
  payload: z.object({
    storeId: z.string(),
    storeName: z.string(),
    phone: z.string(),
    templateKey: z.string().optional(),
    salesRepId: z.string().optional(),
    city: z.string().optional(),
  }),
});
export type MerchantOnboardingHandoff = z.infer<typeof MerchantOnboardingHandoffSchema>;

export const DeliveryStatusUpdatedSchema = BaseEventSchema.extend({
  type: z.literal(EventType.DELIVERY_STATUS_UPDATED),
  payload: z.object({
    orderId: z.string(),
    storeId: z.string().optional(),
    status: z.string(),
    deliveryPartner: z.string().optional(),
    etaMinutes: z.number().optional(),
    customerPhone: z.string().optional(),
  }),
});
export type DeliveryStatusUpdated = z.infer<typeof DeliveryStatusUpdatedSchema>;

export const MrrReportScheduledSchema = BaseEventSchema.extend({
  type: z.literal(EventType.MRR_REPORT_SCHEDULED),
  payload: z.object({
    scheduleKey: z.string(),
    periodStart: z.string(),
    periodEnd: z.string(),
    currency: z.string().default('INR'),
  }),
});
export type MrrReportScheduled = z.infer<typeof MrrReportScheduledSchema>;

export const ApprovalRequiredSchema = BaseEventSchema.extend({
  type: z.literal(EventType.APPROVAL_REQUIRED),
  payload: z.object({
    workflowKey: z.string(),
    reason: z.string(),
    riskLevel: z.enum(['MEDIUM', 'HIGH', 'CRITICAL']).default('HIGH'),
    requiredRole: z.enum(['super_admin', 'finance']).optional(),
    amount: z.number().optional(),
    targetEntityId: z.string().optional(),
  }),
});
export type ApprovalRequired = z.infer<typeof ApprovalRequiredSchema>;

export const ApprovalResolvedSchema = BaseEventSchema.extend({
  type: z.literal(EventType.APPROVAL_RESOLVED),
  payload: z.object({
    checkpointId: z.string(),
    outboxId: z.string().optional(),
    decision: z.enum(['APPROVED', 'REJECTED']),
    resolvedBy: z.string(),
    resolvedRole: z.string(),
    note: z.string().optional(),
  }),
});
export type ApprovalResolved = z.infer<typeof ApprovalResolvedSchema>;
