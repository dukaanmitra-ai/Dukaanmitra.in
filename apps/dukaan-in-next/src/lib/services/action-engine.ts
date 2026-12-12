import { LedgerService } from '../modules/ledger/services/ledger-service';
import {
  createCoreApprovalProposal,
  getCoreStore,
} from './core-engine-client';
import crypto from 'crypto';

/**
 * ActionEngine: The Multi-Layer Safety Boundary.
 *
 * AI proposes -> Owner / Finance approves in core-engine PostgreSQL -> Service executes.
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
}

interface ActionPolicy {
  risk: RiskLevel;
  requiresApproval: boolean;
}

const ACTION_POLICIES: Record<string, ActionPolicy> = {
  ADD_LEDGER_ENTRY: { risk: 'HIGH', requiresApproval: true },
  SEND_REMINDER: { risk: 'LOW', requiresApproval: false },
};

export async function executeAction(
  action: ExecuteActionInput | null | undefined,
  actor: Partial<ActionActor> | null | undefined,
  correlationId: string = crypto.randomUUID()
): Promise<{ success: boolean; message?: string; proposalId?: string; entryId?: string }> {
  try {
    if (!action?.type || !action?.payload?.shopId || !actor?.id || !actor?.role) {
      return { success: false, message: 'Malformed action.' };
    }

    const shopId = action.payload.shopId;
    const validActor: ActionActor = {
      id: actor.id,
      role: actor.role,
      shopId: actor.shopId || shopId,
    };

    // Verify store status via authoritative core-engine PostgreSQL API
    const store = await getCoreStore(shopId, validActor);
    if (store?.status === 'locked' || store?.status === 'suspended') {
      return { success: false, message: 'Subscription required.' };
    }

    const policy = ACTION_POLICIES[action.type] || { risk: 'HIGH', requiresApproval: true };

    // Layer 1: Proposal Logic (System-generated proposals persisted in core-engine PostgreSQL)
    if (policy.requiresApproval && validActor.role === 'system') {
      const proposal = await createCoreApprovalProposal(shopId, validActor, {
        actionType: action.type,
        payload: {
          shopId,
          customerPhone: action.payload.customerPhone,
          transaction: action.payload.transaction,
          correlationId,
        },
        riskLevel: policy.risk === 'LOW' ? 'MEDIUM' : policy.risk,
        idempotencyKey: `proposal:${shopId}:${correlationId}`,
      });
      return {
        success: true,
        proposalId: proposal.proposalId,
        message: 'Aapka entry check ke liye dashboard par bhej diya gaya hai. 👍',
      };
    }

    // Layer 2: Domain Execution via core-engine PostgreSQL LedgerService
    if (action.type === 'ADD_LEDGER_ENTRY') {
      const { customerPhone, transaction } = action.payload;
      const transactionType = transaction?.type;
      const safeAmount =
        typeof transaction?.amount === 'number' && Number.isFinite(transaction.amount)
          ? transaction.amount
          : 0;
      if (
        !customerPhone ||
        !transaction ||
        !transactionType ||
        (transactionType !== 'credit' && transactionType !== 'payment')
      ) {
        return { success: false, message: 'Invalid ledger transaction payload.' };
      }

      const entryId = await LedgerService.addEntry(
        validActor,
        shopId,
        {
          customerPhone,
          customerName: transaction.customer_name || undefined,
          amount: safeAmount,
          item: transaction.items || undefined,
          type: transactionType,
          source: validActor.role === 'system' ? 'whatsapp-ai' : 'app-ai',
        },
        correlationId
      );

      return { success: true, entryId };
    }

    return { success: true };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Execution error.';
    console.error('[API_ERROR] Action execution failed', { correlationId, message });
    return { success: false, message };
  }
}
