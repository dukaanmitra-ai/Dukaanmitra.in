
import { adminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { LedgerService } from '../modules/ledger/services/ledger-service';
import crypto from 'crypto';

/**
 * ActionEngine: The Multi-Layer Safety Boundary.
 * 
 * AI proposes -> Owner approves -> Service executes.
 */

type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';
type TransactionType = 'credit' | 'payment';

interface ExecuteActionPayload {
    shopId?: string;
    customerPhone?: string;
    transaction?: {
        customer_name?: string;
        amount?: number;
        items?: string;
        type?: TransactionType;
    };
}

interface ExecuteActionInput {
    type?: string;
    proposalId?: string;
    payload?: Partial<ExecuteActionPayload>;
}

interface ActionActor {
  id: string;
  role: string;
  shopId?: string;
}

interface ActionPolicy {
    risk: RiskLevel;
    requiresApproval: boolean;
}

const ACTION_POLICIES: Record<string, ActionPolicy> = {
    'ADD_LEDGER_ENTRY': { risk: 'HIGH', requiresApproval: true },
    'SEND_REMINDER': { risk: 'LOW', requiresApproval: false },
};

const APPROVER_ROLES = new Set(['owner', 'franchise_admin', 'super_admin']);

export interface ExecuteActionResult {
  success: boolean;
  statusCode?: number;
  proposalId?: string;
  proposalCreated?: boolean;
  message?: string;
}

export async function executeAction(
  action: ExecuteActionInput | null | undefined, 
  actor: Partial<ActionActor> | null | undefined,
  correlationId: string = crypto.randomUUID()
): Promise<ExecuteActionResult> {
  try {
    if (!action?.type || !action?.payload?.shopId || !actor?.id || !actor?.role) {
      return { success: false, statusCode: 400, message: "Malformed action." };
    }

    const shopId = action.payload.shopId;

    // Tenant isolation check
    if (actor.role !== 'super_admin' && actor.shopId !== shopId) {
      return { success: false, statusCode: 403, message: "Forbidden: tenant isolation violation." };
    }

    const shopDoc = await adminDb.collection('shops').doc(shopId).get();
    const shopData = shopDoc.data();

    if (shopData?.status === 'locked' || shopData?.status === 'suspended') {
        return { success: false, statusCode: 403, message: "Subscription required." };
    }

    const policy = ACTION_POLICIES[action.type] || { risk: 'HIGH', requiresApproval: true };
    const isHighRisk = policy.risk === 'HIGH' || policy.requiresApproval;

    // Layer 1: Human Approval Gate for HIGH risk actions
    if (isHighRisk) {
      // Automated workers must always create a proposal and never post directly
      if (actor.role === 'system') {
        const proposalId = await createProposal(action, correlationId);
        return {
          success: true,
          statusCode: 202,
          proposalId,
          proposalCreated: true,
          message: "Aapka entry check ke liye dashboard par bhej diya gaya hai. 👍",
        };
      }

      // Non-approver human roles cannot execute HIGH risk actions directly
      if (!APPROVER_ROLES.has(actor.role)) {
        const proposalId = action.proposalId
          ? undefined
          : await createProposal(action, correlationId);
        return {
          success: false,
          statusCode: 403,
          proposalId,
          proposalCreated: Boolean(proposalId),
          message: "Forbidden: approver role required for high-risk action.",
        };
      }

      // Approver roles may directly execute ONLY explicitly approved proposals
      if (!action.proposalId) {
        const proposalId = await createProposal(action, correlationId);
        return {
          success: true,
          statusCode: 202,
          proposalId,
          proposalCreated: true,
          message: "Proposal created. Explicit approval with proposalId is required before execution.",
        };
      }

      const proposalRef = adminDb
        .collection('shops')
        .doc(shopId)
        .collection('insights')
        .doc(action.proposalId);
      const proposalDoc = await proposalRef.get();
      const proposalData = proposalDoc.data();
      if (!proposalDoc.exists || proposalData?.type !== 'ACTION_REQUIRED') {
        return {
          success: false,
          statusCode: 403,
          message: "Forbidden: valid pending proposal is required for direct execution.",
        };
      }
    }

    // Layer 2: Domain Execution
    if (action.type === 'ADD_LEDGER_ENTRY') {
        const { shopId, customerPhone, transaction } = action.payload;
        const transactionType = transaction?.type;
        const safeAmount = typeof transaction?.amount === 'number' && Number.isFinite(transaction.amount) ? transaction.amount : 0;
        if (!customerPhone || !transaction || !transactionType || (transactionType !== 'credit' && transactionType !== 'payment')) {
          return { success: false, statusCode: 400, message: 'Invalid ledger transaction payload.' };
        }

        await LedgerService.addEntry(actor as ActionActor, shopId, {
            customerPhone,
            customerName: transaction.customer_name || undefined,
            amount: safeAmount,
            item: transaction.items || undefined,
            type: transactionType,
            source: 'app-ai'
        }, correlationId);
    }

    return { success: true, statusCode: 200 };

  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Execution error.";
    console.error('[API_ERROR] Action execution failed', { correlationId, message });
    return { success: false, statusCode: 500, message };
  }
}

async function createProposal(action: ExecuteActionInput, correlationId: string): Promise<string> {
    try {
      const { shopId, customerPhone, transaction } = action.payload || {};
      if (!shopId) {
        throw new Error('Missing shopId for proposal creation.');
      }
      const insightRef = adminDb.collection('shops').doc(shopId).collection('insights').doc();
      
      await insightRef.set({
          id: insightRef.id,
          type: 'ACTION_REQUIRED',
          title: `Verify ${transaction?.type || 'transaction'} entry`,
          message: `${transaction?.customer_name || customerPhone || 'Customer'} ke liye ₹${transaction?.amount ?? 0} add karein?`,
          action_label: "Approve & Add",
          action_type: action.type,
          action_payload: action.payload,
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
