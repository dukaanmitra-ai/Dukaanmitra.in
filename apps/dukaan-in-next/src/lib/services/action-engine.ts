import { adminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { LedgerService } from '../modules/ledger/services/ledger-service';
import { hasDukaanPermission, hasShopAccess, isCanonicalRole } from '@/lib/security/rbac';
import crypto from 'crypto';

/**
 * ActionEngine: The Multi-Layer Safety Boundary.
 *
 * AI proposes -> Verified client/finance/super_admin approves -> Service executes.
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
    payload?: Partial<ExecuteActionPayload>;
}

interface ActionActor {
  id: string;
  role: string;
  shopId?: string;
  tenantIds?: string[];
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
): Promise<{ success: boolean; queued?: boolean; message?: string }> {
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

    // Layer 1: Proposal Logic — system callers ALWAYS queue approval proposals and never execute directly
    if (actor.role === 'system') {
        await createProposal(action, correlationId);
        return {
          success: true,
          queued: true,
          message: "Aapka entry check ke liye dashboard par bhej diya gaya hai. 👍",
        };
    }

    const policy = ACTION_POLICIES[action.type] || { risk: 'HIGH', requiresApproval: true };
    const permissionKey = `action:${action.type}`;

    // Layer 2: Five-tier RBAC and tenant boundary enforcement
    if (!isCanonicalRole(actor.role) || !hasDukaanPermission(permissionKey, actor.role)) {
        return {
          success: false,
          message: `Forbidden: role '${actor.role}' cannot execute ${action.type}.`,
        };
    }

    if (
      !hasShopAccess(actor.role, shopId, {
        claimTenantIds: actor.tenantIds,
        profileShopId: actor.shopId,
      })
    ) {
        return {
          success: false,
          message: 'Forbidden: caller is not authorized for this shop.',
        };
    }

    // Layer 3: Domain Execution
    if (action.type === 'ADD_LEDGER_ENTRY') {
        const { customerPhone, transaction } = action.payload;
        const transactionType = transaction?.type;
        const safeAmount = typeof transaction?.amount === 'number' && Number.isFinite(transaction.amount) ? transaction.amount : 0;
        if (!customerPhone || !transaction || !transactionType || (transactionType !== 'credit' && transactionType !== 'payment')) {
          return { success: false, message: 'Invalid ledger transaction payload.' };
        }

        await LedgerService.addEntry(actor as ActionActor, shopId, {
            customerPhone,
            customerName: transaction.customer_name || undefined,
            amount: safeAmount,
            item: transaction.items || undefined,
            type: transactionType,
            source: 'app-ai',
        }, correlationId);
    } else if (policy.requiresApproval) {
        await createProposal(action, correlationId);
        return { success: true, queued: true };
    }

    return { success: true };

  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Execution error.";
    console.error('[API_ERROR] Action execution failed', { correlationId, message });
    return { success: false, message };
  }
}

async function createProposal(action: ExecuteActionInput, correlationId: string) {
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
    } catch (error) {
      console.error('[API_ERROR] createProposal failed', { correlationId, error });
      throw error;
    }
}
