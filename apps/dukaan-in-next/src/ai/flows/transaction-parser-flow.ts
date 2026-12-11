
/**
 * @fileOverview Parses natural language transaction strings into structured data.
 *
 * - parseTransaction - A function to parse a Hinglish transaction query.
 * - ParseTransactionInput - The input type for the parseTransaction function.
 * - ParseTransactionOutput - The return type for the parseTransaction function.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';

export const MAX_KHATA_CORRECTION_EXAMPLES = 5;

export interface KhataCorrectionExample {
  query: string;
  phone?: string;
  customer_name: string;
  amount: number;
  items: string;
  type: 'credit' | 'payment';
}

export type KhataCorrectionsLoader = (
  shopId: string,
  limitCount?: number
) => Promise<KhataCorrectionExample[]>;

const ParseTransactionInputSchema = z.object({
  query: z.string().describe('The natural language transaction query from the user.'),
  shopId: z.string().optional().describe('Tenant shop ID used to load recent verified khata corrections.'),
});
export type ParseTransactionInput = z.infer<typeof ParseTransactionInputSchema>;

const ParseTransactionPromptInputSchema = ParseTransactionInputSchema.extend({
  dynamicExamples: z.string().optional().describe('Formatted shop-specific verified correction examples.'),
});

export const ParseTransactionOutputSchema = z.object({
  phone: z.string().optional().describe("The customer's 10-digit phone number, if mentioned."),
  customer_name: z.string().describe("The name of the customer. If no name is found, defaults to 'Customer'."),
  amount: z.number().describe('The transaction amount as an integer.'),
  items: z.string().describe('A string listing the items involved in the transaction.'),
  type: z.enum(['credit', 'payment']).describe('The type of transaction: credit (udhaar) or payment (jama).'),
  confidence_score: z.number().min(0).max(1).describe('The AI model\'s confidence in the accuracy of the parsed data.'),
});
export type ParseTransactionOutput = z.infer<typeof ParseTransactionOutputSchema>;

/**
 * Formats up to MAX_KHATA_CORRECTION_EXAMPLES tenant-scoped verified corrections
 * into few-shot prompt lines while strictly bounding token budget.
 */
export function formatDynamicCorrectionExamples(examples: KhataCorrectionExample[]): string {
  const bounded = examples.slice(0, MAX_KHATA_CORRECTION_EXAMPLES);
  if (bounded.length === 0) {
    return 'None yet.';
  }
  return bounded
    .map((ex) => {
      const payload: Record<string, unknown> = {
        ...(ex.phone ? { phone: ex.phone } : {}),
        customer_name: ex.customer_name,
        amount: ex.amount,
        items: ex.items,
        type: ex.type.toUpperCase(),
        confidence_score: 0.99,
      };
      return `- "${ex.query.replace(/"/g, '\\"')}" -> ${JSON.stringify(payload)}`;
    })
    .join('\n');
}

/**
 * Loads up to 5 recent verified Hinglish khata corrections strictly scoped to `shops/{shopId}/khata_corrections`.
 */
export async function loadRecentKhataCorrections(
  shopId: string,
  limitCount = MAX_KHATA_CORRECTION_EXAMPLES,
  firestoreDb?: any
): Promise<KhataCorrectionExample[]> {
  const cleanShopId = shopId?.trim();
  if (!cleanShopId) return [];
  const boundedLimit = Math.min(Math.max(limitCount, 1), MAX_KHATA_CORRECTION_EXAMPLES);

  try {
    let db = firestoreDb;
    if (!db && typeof window === 'undefined') {
      const mod = await import('@/lib/firebase-admin');
      db = mod.adminDb;
    }
    if (!db) return [];

    let ref = db.collection('shops').doc(cleanShopId).collection('khata_corrections');
    if (typeof ref.where === 'function') {
      ref = ref.where('verified', '==', true);
    }
    if (typeof ref.orderBy === 'function') {
      ref = ref.orderBy('createdAt', 'desc');
    }
    if (typeof ref.limit === 'function') {
      ref = ref.limit(boundedLimit);
    }
    const snap = await ref.get();
    const results: KhataCorrectionExample[] = [];
    for (const docSnap of snap.docs || []) {
      const data = docSnap.data?.() ?? {};
      // Enforce strict tenant isolation
      if (data.shop_id && data.shop_id !== cleanShopId) continue;
      if (data.verified === false) continue;
      const corrected = data.corrected_parse ?? data;
      const rawQuery = typeof data.raw_query === 'string' ? data.raw_query : data.query;
      if (!rawQuery || typeof corrected.amount !== 'number') continue;
      results.push({
        query: rawQuery,
        phone: typeof corrected.phone === 'string' && corrected.phone.trim() ? corrected.phone.trim() : undefined,
        customer_name: typeof corrected.customer_name === 'string' ? corrected.customer_name : 'Customer',
        amount: corrected.amount,
        items: typeof corrected.items === 'string' ? corrected.items : 'Unknown',
        type: String(corrected.type || 'credit').toLowerCase() === 'payment' ? 'payment' : 'credit',
      });
      if (results.length >= boundedLimit) break;
    }
    return results;
  } catch (err) {
    console.warn('[transactionParserFlow] Could not load khata corrections:', err);
    return [];
  }
}

let customCorrectionsLoader: KhataCorrectionsLoader | null = null;

export function setKhataCorrectionsLoaderForTesting(loader: KhataCorrectionsLoader | null): void {
  customCorrectionsLoader = loader;
}

export async function parseTransaction(input: ParseTransactionInput): Promise<ParseTransactionOutput> {
  // AI flow types are case-sensitive, so we map our lowercase to the schema's uppercase
  const flowResult = await transactionParserFlow(input);
  return {
    ...flowResult,
    type: flowResult.type.toLowerCase() as 'credit' | 'payment'
  };
}

const transactionParserPrompt = ai.definePrompt({
  name: 'transactionParserPrompt',
  input: { schema: ParseTransactionPromptInputSchema },
  // The model seems to work better with uppercase enums, so we define it here and convert it in our wrapper.
  output: { schema: z.object({
    phone: z.string().optional().describe("The customer's 10-digit phone number, if mentioned."),
    customer_name: z.string().describe("The name of the customer. If no name is found, defaults to 'Customer'."),
    amount: z.number().describe('The transaction amount as an integer.'),
    items: z.string().describe('A string listing the items involved in the transaction.'),
    type: z.enum(['CREDIT', 'PAYMENT']).describe('The type of transaction: CREDIT (udhaar) or PAYMENT (jama).'),
    confidence_score: z.number().min(0).max(1).describe('The AI model\'s confidence in the accuracy of the parsed data.'),
  }) },
  prompt: `Role: Indian Kirana Billing Expert.
Task: Extract billing info from Hinglish/Local retail slang WhatsApp messages.

Classification Rules:
- "Udhaar", "Baaki", "Likhlena", "Credit", "Udari" -> Action: "CREDIT"
- "Jama", "Diya", "Received", "Paid", "Naga", "Payment" -> Action: "PAYMENT"

Input Examples:
- "Dudh 50" -> { "customer_name": "Customer", "amount": 50, "items": "Doodh", "type": "CREDIT", "confidence_score": 0.95 }
- "9876543210 Pappu 120 sabji jama" -> { "phone": "9876543210", "customer_name": "Pappu", "amount": 120, "items": "Sabji", "type": "PAYMENT", "confidence_score": 0.98 }
- "Rahul ne 200 ka tel liya" -> { "customer_name": "Rahul", "amount": 200, "items": "Tel", "type": "CREDIT", "confidence_score": 0.97 }
- "Ramesh paid 150" -> { "customer_name": "Ramesh", "amount": 150, "items": "Unknown", "type": "PAYMENT", "confidence_score": 0.96 }

Shop-Specific Verified Corrections (prioritize these local nicknames, item spellings, and conventions):
{{dynamicExamples}}

Constraint:
- Return STRICT valid JSON only.
- Output Fields: phone (string, optional 10-digit), customer_name, amount (Integer), items (String), type (CREDIT/PAYMENT), confidence_score (0-1).
- If no customer name is mentioned, use "Customer".
- If no items are mentioned, use "Unknown".

Here is the user query to parse:
{{query}}
`,
});

const transactionParserFlow = ai.defineFlow(
  {
    name: 'transactionParserFlow',
    inputSchema: ParseTransactionInputSchema,
    outputSchema: z.object({
      phone: z.string().optional(),
      customer_name: z.string(),
      amount: z.number(),
      items: z.string(),
      type: z.enum(['CREDIT', 'PAYMENT']),
      confidence_score: z.number()
    }),
  },
  async input => {
    const loader = customCorrectionsLoader ?? ((sid: string) => loadRecentKhataCorrections(sid, MAX_KHATA_CORRECTION_EXAMPLES));
    const corrections = input.shopId ? await loader(input.shopId, MAX_KHATA_CORRECTION_EXAMPLES) : [];
    const dynamicExamples = formatDynamicCorrectionExamples(corrections);
    const { output } = await transactionParserPrompt({
      ...input,
      dynamicExamples,
    });
    return output!;
  }
);
