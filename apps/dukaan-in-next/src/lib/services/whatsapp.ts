
import crypto from 'crypto';
import { processMessage } from "./agent-runner";
import { adminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { signEventPayload } from './server-event-publisher';

/**
 * Handles the incoming WhatsApp message payload from the webhook.
 * This function runs asynchronously and should not be awaited by the webhook endpoint.
 * @param body - The parsed JSON body from the WhatsApp webhook.
 */
export function handleWhatsAppMessage(body: any) {
    new Promise<void>(async (resolve) => {
        try {
            console.log('[WhatsAppService] Received webhook payload:', JSON.stringify(body, null, 2));

            if (body.object === 'whatsapp_business_account' && body.entry) {
                for (const entry of body.entry) {
                    if (entry.changes) {
                        for (const change of entry.changes) {
                            if (change.field === 'messages' && change.value.messages) {
                                for (const message of change.value.messages) {
                                    
                                    const messageId = message.id;
                                    const interactionRef = adminDb.collection('interactions').doc(messageId);
                                    const interactionDoc = await interactionRef.get();

                                    if (interactionDoc.exists) {
                                        console.log(`[WhatsAppService] Duplicate interaction ID ${messageId} received. Ignoring.`);
                                        continue;
                                    }
                                    
                                    if (message.type === 'text') {
                                        const normalizedMessage = {
                                            from: message.from,
                                            to: change.value.metadata.display_phone_number,
                                            text: message.text.body,
                                            messageId: message.id,
                                        };

                                        const shopCodeMatch = normalizedMessage.text.match(/#(\w+)/);
                                        const shopId = shopCodeMatch ? shopCodeMatch[1].toUpperCase() : undefined;
                                        
                                        // Create a structured interaction log. This is the first write.
                                        const interactionData = {
                                            interactionId: messageId,
                                            shop_id: shopId,
                                            sender_phone: normalizedMessage.from,
                                            sender_type: 'customer',
                                            raw_message: normalizedMessage.text,
                                            processing_status: 'received',
                                            created_at: FieldValue.serverTimestamp(),
                                        };
                                        await interactionRef.set(interactionData);
                                        
                                        // Route to the unified message processor
                                        await processMessage(normalizedMessage);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } catch (error) {
            console.error('[WhatsAppService] Error in handleWhatsAppMessage:', error);
        }
        resolve();
    }).catch(e => console.error('[WhatsAppService] Unhandled promise rejection in handleWhatsAppMessage:', e));
}


/**
 * A utility function to retry an async operation with exponential backoff.
 * @param fn The async function to retry.
 * @param retries Number of retries.
 * @param delayMs Initial delay in milliseconds.
 * @param operationName A name for the operation for logging.
 */
async function withRetry<T>(fn: () => Promise<T>, retries = 3, delayMs = 1000, operationName = 'operation'): Promise<T> {
  let lastError: Error | undefined;
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (error: any) {
      lastError = error;
      console.warn(`[Retry] ${operationName} attempt ${i + 1} failed. Retrying in ${delayMs * (i + 1)}ms...`, error.message);
      await new Promise(resolve => setTimeout(resolve, delayMs * (i + 1))); // Basic exponential backoff
    }
  }
  throw new Error(`[Retry] ${operationName} failed after ${retries} attempts. Last error: ${lastError?.message}`);
}


export interface SendWhatsAppOptions {
    actorId?: string;
    actorRole?: 'super_admin' | 'sales_rep' | 'delivery_lead' | 'finance' | 'client';
    idempotencyKey?: string;
    n8nWebhookUrl?: string;
    webhookSecret?: string;
    fetchImpl?: typeof fetch;
}

/**
 * Emits an outbound WhatsApp notification event to the self-hosted n8n
 * `whatsapp-outbound` workflow with HMAC-SHA256 signature, 5-tier RBAC actor
 * metadata, and an Idempotency-Key instead of calling provider APIs directly.
 * @param to - The recipient's phone number.
 * @param text - The message text to send.
 * @param options - Optional actor/idempotency/n8n overrides.
 */
export async function sendWhatsAppMessage(
    to: string,
    text: string,
    options: SendWhatsAppOptions = {}
): Promise<void> {
    console.log(`[WhatsAppService] Routing outbound message to ${to} via n8n: "${text}"`);

    const baseUrl = (
        process.env.N8N_WEBHOOK_BASE_URL ||
        'http://n8n:5678/webhook'
    ).replace(/\/+$/, '');
    const url =
        options.n8nWebhookUrl ||
        process.env.N8N_WEBHOOK_WHATSAPP_OUTBOUND ||
        `${baseUrl}/whatsapp-outbound`;
    const secret =
        options.webhookSecret ||
        process.env.N8N_WEBHOOK_SECRET ||
        process.env.INTEGRATION_HMAC_SECRET ||
        'dukaanmitra-dev-webhook-secret';

    const actorId = options.actorId || 'dukaan-in-next:whatsapp-service';
    const actorRole = options.actorRole || 'sales_rep';
    const idempotencyKey =
        options.idempotencyKey ||
        `wa-next:${to}:${crypto.createHash('sha256').update(`${to}:${text}`).digest('hex').slice(0, 16)}`;
    const timestamp = new Date().toISOString();

    const envelope = {
        eventId: `evt_wa_${crypto.randomUUID()}`,
        eventType: 'whatsapp.outbound',
        workflowKey: 'whatsapp-outbound',
        idempotencyKey,
        actor: {
            id: actorId,
            role: actorRole,
        },
        timestamp,
        payload: {
            messaging_product: 'whatsapp',
            to,
            type: 'text',
            text: { body: text },
            channel: 'DUKAAN_IN_NEXT',
        },
    };

    const rawBody = JSON.stringify(envelope);
    const signature = signEventPayload(rawBody, secret);
    const fetchFn = options.fetchImpl || globalThis.fetch;

    const sendOperation = async () => {
        const response = await fetchFn(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-DukaanMitra-Signature': signature,
                'X-DukaanMitra-Timestamp': timestamp,
                'X-DukaanMitra-Workflow': 'whatsapp-outbound',
                'Idempotency-Key': idempotencyKey,
                'X-Actor-Id': actorId,
                'X-Actor-Role': actorRole,
            },
            body: rawBody,
        });

        if (!response.ok) {
            const responseData = await response.json().catch(() => ({}));
            // Throw an error to trigger the retry mechanism
            throw new Error(`n8n Webhook Error ${response.status}: ${JSON.stringify(responseData)}`);
        }

        return response.json().catch(() => ({ ok: true }));
    };

    try {
        const responseData = await withRetry(sendOperation, 3, 1000, `Dispatch n8n WhatsApp event to ${to}`);
        console.log('[WhatsAppService] Outbound event dispatched to n8n successfully:', responseData);
    } catch (error) {
        console.error(`[WhatsAppService] CRITICAL: Failed to dispatch message to n8n for ${to} after multiple retries.`, error);

        const logData = {
            event: 'whatsapp_send_failure',
            level: 'CRITICAL',
            details: {
                to,
                text,
                idempotencyKey,
                error: (error as Error).message,
            },
            createdAt: FieldValue.serverTimestamp(),
        };
        adminDb.collection('logs').add(logData).catch(logErr => {
            console.error("ULTIMATE FAILURE: Could not even write to failure log.", logErr);
        });
    }
}
