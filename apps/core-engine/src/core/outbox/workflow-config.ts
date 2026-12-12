import { BaseEvent, EventType } from '../events/types';
import { ActorRole } from './rbac';

export interface WorkflowRouteConfig {
  workflowKey: string;
  targetUrl: string;
  maxAttempts: number;
}

export interface ApprovalEvaluation {
  requiresApproval: boolean;
  reason?: string;
  riskLevel: 'MEDIUM' | 'HIGH' | 'CRITICAL';
  requiredRoles: ActorRole[];
}

export interface WorkflowConfigOptions {
  baseUrl?: string;
  webhookUrls?: Partial<Record<EventType, string>>;
  highRiskFinancialThresholdInr?: number;
  defaultMaxAttempts?: number;
}

const DEFAULT_WORKFLOW_KEYS: Partial<Record<EventType, string>> = {
  [EventType.KHATA_PARSED]: 'khata-parsed',
  [EventType.MERCHANT_ONBOARDING_HANDOFF]: 'merchant-onboarding-handoff',
  [EventType.STORE_ONBOARDED]: 'merchant-onboarding-handoff',
  [EventType.DELIVERY_STATUS_UPDATED]: 'delivery-status-updated',
  [EventType.MRR_REPORT_SCHEDULED]: 'mrr-report-scheduled',
  [EventType.APPROVAL_REQUIRED]: 'approval-required',
  [EventType.APPROVAL_RESOLVED]: 'approval-required',
  [EventType.WHATSAPP_MESSAGE_RECEIVED]: 'whatsapp-ingress',
  [EventType.MEDIA_RECEIVED]: 'whatsapp-ingress',
  [EventType.OUTBOUND_MESSAGE_READY]: 'whatsapp-outbound',
};

const ENV_WEBHOOK_MAP: Partial<Record<EventType, string>> = {
  [EventType.KHATA_PARSED]: 'N8N_WEBHOOK_KHATA_PARSED',
  [EventType.MERCHANT_ONBOARDING_HANDOFF]: 'N8N_WEBHOOK_MERCHANT_ONBOARDING',
  [EventType.STORE_ONBOARDED]: 'N8N_WEBHOOK_MERCHANT_ONBOARDING',
  [EventType.DELIVERY_STATUS_UPDATED]: 'N8N_WEBHOOK_DELIVERY_STATUS',
  [EventType.MRR_REPORT_SCHEDULED]: 'N8N_WEBHOOK_MRR_REPORT',
  [EventType.APPROVAL_REQUIRED]: 'N8N_WEBHOOK_APPROVAL_REQUIRED',
  [EventType.APPROVAL_RESOLVED]: 'N8N_WEBHOOK_APPROVAL_REQUIRED',
  [EventType.WHATSAPP_MESSAGE_RECEIVED]: 'N8N_WEBHOOK_WHATSAPP_INGRESS',
  [EventType.MEDIA_RECEIVED]: 'N8N_WEBHOOK_WHATSAPP_INGRESS',
  [EventType.OUTBOUND_MESSAGE_READY]: 'N8N_WEBHOOK_WHATSAPP_OUTBOUND',
};

export function resolveWorkflowRoute(
  eventType: EventType,
  options: WorkflowConfigOptions = {}
): WorkflowRouteConfig | null {
  const workflowKey = DEFAULT_WORKFLOW_KEYS[eventType];
  if (!workflowKey) {
    return null;
  }

  const maxAttempts =
    options.defaultMaxAttempts ??
    Number(process.env.OUTBOX_MAX_ATTEMPTS || 5);

  const overrideUrl = options.webhookUrls?.[eventType];
  if (overrideUrl) {
    return { workflowKey, targetUrl: overrideUrl, maxAttempts };
  }

  const envVar = ENV_WEBHOOK_MAP[eventType];
  if (envVar && process.env[envVar]) {
    return { workflowKey, targetUrl: process.env[envVar]!, maxAttempts };
  }

  const baseUrl = (options.baseUrl || process.env.N8N_WEBHOOK_BASE_URL || 'http://localhost:5678/webhook').replace(
    /\/+$/,
    ''
  );
  return {
    workflowKey,
    targetUrl: `${baseUrl}/${workflowKey}`,
    maxAttempts,
  };
}

/**
 * Evaluates whether an incoming event must pause at a human-in-the-loop
 * ApprovalCheckpoint before being dispatched to n8n.
 */
export function evaluateApprovalRequirement(
  event: BaseEvent,
  options: WorkflowConfigOptions = {}
): ApprovalEvaluation {
  const threshold =
    options.highRiskFinancialThresholdInr ??
    Number(process.env.HIGH_RISK_FINANCIAL_THRESHOLD_INR || 50000);

  const payload = event.payload || {};
  const metadata = event.metadata || {};
  const amount = typeof payload.amount === 'number' ? payload.amount : Number(payload.amount || 0);

  if (event.type === EventType.APPROVAL_REQUIRED) {
    const requiredRole = payload.requiredRole || metadata.requiredRole;
    const requiredRoles: ActorRole[] =
      requiredRole === 'super_admin' ? ['super_admin'] : ['super_admin', 'finance'];
    return {
      requiresApproval: true,
      reason: String(payload.reason || 'Explicit super_admin/finance approval required before workflow dispatch'),
      riskLevel: (payload.riskLevel as ApprovalEvaluation['riskLevel']) || 'HIGH',
      requiredRoles,
    };
  }

  if (payload.requiresApproval === true || metadata.requiresApproval === true) {
    const requiredRoles: ActorRole[] =
      payload.requiredRole === 'super_admin' || metadata.requiresSuperAdmin === true
        ? ['super_admin']
        : ['super_admin', 'finance'];
    return {
      requiresApproval: true,
      reason: String(payload.approvalReason || 'Event flagged for manual approval checkpoint'),
      riskLevel: (payload.riskLevel as ApprovalEvaluation['riskLevel']) || 'HIGH',
      requiredRoles,
    };
  }

  if (
    (event.type === EventType.KHATA_PARSED || event.type === EventType.SALE_ADD) &&
    Number.isFinite(amount) &&
    amount >= threshold
  ) {
    return {
      requiresApproval: true,
      reason: `High-risk financial posting of ₹${amount} meets or exceeds approval threshold of ₹${threshold}`,
      riskLevel: amount >= threshold * 2 ? 'CRITICAL' : 'HIGH',
      requiredRoles: ['super_admin', 'finance'],
    };
  }

  return {
    requiresApproval: false,
    riskLevel: 'MEDIUM',
    requiredRoles: [],
  };
}
