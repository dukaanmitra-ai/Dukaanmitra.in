import crypto from 'crypto';
import { EventType } from '../events/types';

export const ACTOR_ROLES = [
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
] as const;

export type ActorRole = (typeof ACTOR_ROLES)[number];

export interface ActorContext {
  id: string;
  role: ActorRole;
}

export function isValidActorRole(role: unknown): role is ActorRole {
  return typeof role === 'string' && (ACTOR_ROLES as readonly string[]).includes(role);
}

/**
 * Strict 5-tier RBAC boundaries for event ingestion.
 * Lower-privilege roles cannot trigger finance or super_admin workflows.
 */
const EVENT_ROLE_PERMISSIONS: Record<EventType, readonly ActorRole[]> = {
  // Finance & super_admin protected workflows
  [EventType.KHATA_PARSED]: ['super_admin', 'finance'],
  [EventType.HINGLISH_KHATA_PARSED]: ['super_admin', 'finance'],
  [EventType.MRR_REPORT_SCHEDULED]: ['super_admin', 'finance'],
  [EventType.MRR_REPORT_REQUESTED]: ['super_admin', 'finance'],
  [EventType.APPROVAL_REQUIRED]: ['super_admin', 'finance'],
  [EventType.APPROVAL_RESOLVED]: ['super_admin', 'finance'],
  [EventType.APPROVAL_CREATED]: ['super_admin', 'finance', 'sales_rep', 'delivery_lead'],
  [EventType.APPROVAL_APPROVED]: ['super_admin', 'finance'],
  [EventType.APPROVAL_REJECTED]: ['super_admin', 'finance'],
  [EventType.LEDGER_PROPOSAL_APPROVED]: ['super_admin', 'finance'],
  [EventType.MRR_FORECAST_VARIANCE]: ['super_admin', 'finance'],
  [EventType.CIRCUIT_BREAKER_TRIPPED]: ['super_admin', 'finance'],

  // n8n Event Bridge dispatches & callbacks
  [EventType.N8N_WEBHOOK_DISPATCH]: ['super_admin', 'sales_rep', 'delivery_lead', 'finance'],
  [EventType.N8N_CALLBACK_RECEIVED]: ['super_admin', 'sales_rep', 'delivery_lead', 'finance'],
  [EventType.WORKFLOW_TRIGGERED]: ['super_admin', 'sales_rep', 'delivery_lead', 'finance'],

  // Sales & onboarding handoff workflows
  [EventType.MERCHANT_ONBOARDING_HANDOFF]: ['super_admin', 'sales_rep'],
  [EventType.STORE_ONBOARDED]: ['super_admin', 'sales_rep'],
  [EventType.ONBOARD_START]: ['super_admin', 'sales_rep', 'client'],

  // Delivery & logistics workflows
  [EventType.DELIVERY_STATUS_UPDATED]: ['super_admin', 'delivery_lead'],
  [EventType.STOCK_MOVED]: ['super_admin', 'delivery_lead', 'finance'],

  // Standard operational events
  [EventType.SALE_ADD]: ['super_admin', 'finance', 'sales_rep', 'client'],
  [EventType.BILL_PARSED]: ['super_admin', 'finance', 'client'],
  [EventType.CUSTOMER_UPDATED]: ['super_admin', 'sales_rep', 'finance'],
  [EventType.WHATSAPP_MESSAGE_RECEIVED]: ['super_admin', 'sales_rep', 'delivery_lead', 'finance', 'client'],
  [EventType.OUTBOUND_MESSAGE_READY]: ['super_admin', 'sales_rep', 'delivery_lead', 'finance'],
  [EventType.VOICE_TRANSCRIBED]: ['super_admin', 'sales_rep', 'delivery_lead', 'finance', 'client'],
  [EventType.MEDIA_RECEIVED]: ['super_admin', 'sales_rep', 'delivery_lead', 'finance', 'client'],
  [EventType.OCR_COMPLETED]: ['super_admin', 'finance', 'client'],
  [EventType.DETECTION_COMPLETED]: ['super_admin', 'delivery_lead', 'client'],
  [EventType.INVENTORY_INTENT]: ['super_admin', 'delivery_lead', 'client'],
  [EventType.KNOWLEDGE_CAPTURED]: ['super_admin', 'sales_rep', 'delivery_lead', 'finance', 'client'],
};

export const APPROVER_ROLES: readonly ActorRole[] = ['super_admin', 'finance'];

export function canRoleIngestEvent(role: ActorRole, eventType: EventType): boolean {
  const allowed = EVENT_ROLE_PERMISSIONS[eventType];
  if (!allowed) return role === 'super_admin';
  return allowed.includes(role);
}

export function canRoleResolveApproval(
  role: ActorRole,
  requiredRoles: readonly string[] = APPROVER_ROLES
): boolean {
  if (!APPROVER_ROLES.includes(role)) {
    return false;
  }
  return requiredRoles.includes(role);
}

export function signHmacSha256(rawPayload: string, secret: string): string {
  const digest = crypto.createHmac('sha256', secret).update(rawPayload, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

export function verifyHmacSha256(
  rawPayload: string,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;
  const expected = signHmacSha256(rawPayload, secret);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(signatureHeader.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}
