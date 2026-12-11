
import { adminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { LedgerService } from '../modules/ledger/services/ledger-service';
import { AuditService } from '../modules/audit/services/audit-service';
import { APPROVER_ROLES, AuthGuardError, type VerifiedActor } from '@/lib/server-auth';
import crypto from 'crypto';

/**
 * ActionEngine: The Multi-Layer Safety Boundary.
 * 
 * AI proposes -> Owner approves -> Service executes.
 */

type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';
type TransactionType = 'credit' | 'payment';

export interface ExecuteActionPayload {
    shopId?: string;
    customerPhone?: string;
    transaction?: {
        customer_name?: string;
        amount?: number;
        items?: string;
        type?: TransactionType;
    };
}

export interface ExecuteActionInput {
    type?: string;
    payload?: Partial<ExecuteActionPayload>;
}

export interface ActionActor {
  id: string;
  role: string;
  shopId?: string;
  verified?: boolean;
}

interface ActionPolicy {
    risk: RiskLevel;
    requiresApproval: boolean;
}

const ACTION_POLICIES: Record<string, ActionPolicy> = {
    'ADD_LEDGER_ENTRY': { risk: 'HIGH', requiresApproval: true },
    'SEND_REMINDER': { risk: 'LOW', requiresApproval: false },
};

export async function executeAction(
  action: ExecuteActionInput | null | undefined, 
  actor: Partial<ActionActor> | null | undefined,
  correlationId: string = crypto.randomUUID()
): Promise<{ success: boolean; status?: string; proposalId?: string; message?: string }> {
  try {
    if (!action?.type || !action?.payload?.shopId || !actor?.id || !actor?.role) {
      return { success: false, message: "Malformed action." };
    }

    const shopId = action.payload.shopId;
    const shopDoc = await adminDb.collection('shops').doc(shopId).get();
    const shopData = shopDoc.data();

    if (shopData?.status === 'locked' || shopData?.status === 'suspended') {
        return { success: false, message: "Subscription required." };
    }

    const policy = ACTION_POLICIES[action.type] || { risk: 'HIGH', requiresApproval: true };

    // Layer 1: Mandatory Proposal Gate for all high-risk / approval-required actions regardless of actor.role
    if (policy.requiresApproval) {
        const proposalId = await createProposal(action, actor as ActionActor, correlationId);
        return {
          success: true,
          status: 'pending_approval',
          proposalId,
          message: "Aapka entry check ke liye dashboard par bhej diya gaya hai. 👍"
        };
    }

    return { success: true };

  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Execution error.";
    console.error('[API_ERROR] Action execution failed', { correlationId, message });
    return { success: false, message };
  }
}

export async function approveProposal(
  proposalId: string,
  actor: VerifiedActor,
  requestedShopId?: string,
  correlationId: string = crypto.randomUUID()
): Promise<{ success: boolean; status?: string; proposalId?: string; entryId?: string; message?: string }> {
  if (!actor?.verified || !APPROVER_ROLES.includes(actor.role)) {
    throw new AuthGuardError(403, `Role '${actor?.role || 'unknown'}' is not authorized to approve proposals.`);
  }

  const targetShopId = (requestedShopId || actor.shopId || '').trim();
  if (!targetShopId) {
    throw new AuthGuardError(400, 'Shop ID is required to approve a proposal.');
  }

  if (!actor.shopId || actor.shopId !== targetShopId) {
    throw new AuthGuardError(403, 'Cross-tenant proposal approval denied.');
  }

  const shopRef = adminDb.collection('shops').doc(targetShopId);
  const shopDoc = await shopRef.get();
  const shopData = shopDoc.data();
  if (shopData?.status === 'locked' || shopData?.status === 'suspended') {
    return { success: false, message: 'Subscription required.' };
  }

  const proposalRef = shopRef.collection('insights').doc(proposalId);

  const claimedProposal = await adminDb.runTransaction(async (transaction) => {
    const proposalDoc = await transaction.get(proposalRef);
    if (!proposalDoc.exists) {
      throw new AuthGuardError(404, 'Proposal not found.');
    }

    const data = proposalDoc.data() as Record<string, any>;
    if (data.type !== 'ACTION_REQUIRED' || !data.action_type) {
      throw new AuthGuardError(400, 'Target record is not an actionable proposal.');
    }

    const payloadShopId = data.action_payload?.shopId;
    if (payloadShopId && payloadShopId !== targetShopId) {
      throw new AuthGuardError(403, 'Proposal belongs to a different shop.');
    }

    const currentStatus = data.status ?? 'pending_approval';
    if (currentStatus !== 'pending_approval') {
      throw new AuthGuardError(409, `Proposal has already been resolved (${currentStatus}).`);
    }

    transaction.update(proposalRef, {
      status: 'approved',
      approvedBy: actor.id,
      approvedByRole: actor.role,
      approvedAt: FieldValue.serverTimestamp(),
      isRead: true,
    });

    return {
      actionType: String(data.action_type),
      actionPayload: (data.action_payload || {}) as Partial<ExecuteActionPayload>,
      source: data.createdByRole === 'system' ? ('whatsapp-ai' as const) : ('app-ai' as const),
    };
  });

  if (claimedProposal.actionType === 'ADD_LEDGER_ENTRY') {
    const { customerPhone, transaction } = claimedProposal.actionPayload;
    const transactionType = transaction?.type;
    const safeAmount = typeof transaction?.amount === 'number' && Number.isFinite(transaction.amount) ? transaction.amount : NaN;

    if (
      !customerPhone ||
      !transaction ||
      !transactionType ||
      (transactionType !== 'credit' && transactionType !== 'payment') ||
      !Number.isFinite(safeAmount) ||
      safeAmount <= 0
    ) {
      await proposalRef.update({ status: 'pending_approval', isRead: false }).catch(() => {});
      throw new AuthGuardError(400, 'Invalid ledger transaction payload on proposal.');
    }

    try {
      const entryId = await LedgerService.addEntry(
        actor,
        targetShopId,
        {
          customerPhone,
          customerName: transaction.customer_name || undefined,
          amount: safeAmount,
          item: transaction.items || undefined,
          type: transactionType,
          source: claimedProposal.source,
        },
        correlationId,
        { approvedProposalId: proposalId }
      );

      await AuditService.log({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'proposal:approve',
        targetType: 'proposal',
        targetId: proposalId,
        shopId: targetShopId,
        correlationId,
        after: { status: 'approved', entryId },
      });

      return {
        success: true,
        status: 'approved',
        proposalId,
        entryId,
        message: 'Proposal approved and ledger updated.',
      };
    } catch (error) {
      await proposalRef.update({ status: 'pending_approval', isRead: false }).catch(() => {});
      throw error;
    }
  }

  return {
    success: true,
    status: 'approved',
    proposalId,
    message: 'Proposal approved.',
  };
}

async function createProposal(action: ExecuteActionInput, actor: ActionActor, correlationId: string): Promise<string> {
    try {
      const { shopId, customerPhone, transaction } = action.payload || {};
      if (!shopId) {
        throw new Error('Missing shopId for proposal creation.');
      }
      const insightRef = adminDb.collection('shops').doc(shopId).collection('insights').doc();
      
      await insightRef.set({
          id: insightRef.id,
          type: 'ACTION_REQUIRED',
          status: 'pending_approval',
          title: `Verify ${transaction?.type || 'transaction'} entry`,
          message: `${transaction?.customer_name || customerPhone || 'Customer'} ke liye ₹${transaction?.amount ?? 0} add karein?`,
          action_label: "Approve & Add",
          action_type: action.type,
          action_payload: action.payload,
          createdBy: actor.id,
          createdByRole: actor.role,
          correlationId,
          createdAt: FieldValue.serverTimestamp(),
          isRead: false
      });

      return insightRef.id;
    } catch (error) {
      console.error('[API_ERROR] createProposal failed', { correlationId, error });
      throw error;
    }
}
