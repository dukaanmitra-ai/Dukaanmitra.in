'use server';
/**
 * @fileOverview The DukaanMitra AI Orchestrator Pipeline.
 * Implements a HANDLE -> TRANSFORM -> DELIVER architecture with specialized agents.
 * 
 * - Benjamin: Logic, Calculations, Automation
 * - Harper: Facts, Compliance, Best Practices
 * - Lucas: UX, Simplicity, Business Clarity
 */

import { ai } from '@/ai/genkit';
import { z } from 'zod';
import { adminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { 
  OrchestratorInputSchema, 
  OrchestratorOutputSchema,
  type OrchestratorInput,
  type OrchestratorOutput
} from '@/ai/schemas';

// --- AGENT PROMPTS ---

const orchestratorBrainPrompt = ai.definePrompt({
  name: 'orchestratorBrainPrompt',
  input: { schema: z.string() },
  output: { schema: z.object({
    logicTask: z.string(),
    researchTask: z.string(),
    creativeTask: z.string()
  })},
  prompt: `You are the DukaanMitra AI Orchestrator.
  Break this request into specialized tasks for your agents:
  Request: "{{input}}"
  
  1. Benjamin (Logic/Code): Complex calculations or system design.
  2. Harper (Research): Compliance, standards, facts.
  3. Lucas (UX/Clarity): Human messaging and Kirana-friendly flow.
  `
});

const benjaminPrompt = ai.definePrompt({
  name: 'benjaminPrompt',
  input: { schema: z.string() },
  output: { schema: z.string() },
  prompt: `You are Benjamin — logic and system engineer for DukaanMitra.
  Focus on architecture, automation, and data logic.
  Task: {{input}}`
});

const harperPrompt = ai.definePrompt({
  name: 'harperPrompt',
  input: { schema: z.string() },
  output: { schema: z.string() },
  prompt: `You are Harper — research and compliance expert for Indian SaaS.
  Focus on best practices and risk detection.
  Task: {{input}}`
});

const lucasPrompt = ai.definePrompt({
  name: 'lucasPrompt',
  input: { schema: z.string() },
  output: { schema: z.string() },
  prompt: `You are Lucas — UX and Kirana business clarity expert.
  Focus on simplicity and human-friendly messaging.
  Task: {{input}}`
});

const mergerPrompt = ai.definePrompt({
  name: 'mergerPrompt',
  input: { schema: z.object({
    logic: z.string(),
    research: z.string(),
    creative: z.string(),
    originalMessage: z.string()
  })},
  output: { schema: OrchestratorOutputSchema },
  prompt: `Merge these expert perspectives into a single practical response for a Kirana owner.
  Original: {{originalMessage}}
  Benjamin (Logic): {{logic}}
  Harper (Research): {{research}}
  Lucas (UX): {{creative}}
  
  Optimize for Indian small business usability. Actionable and friendly.`
});

// --- MAIN FLOW ---

export async function orchestrateAI(input: OrchestratorInput): Promise<OrchestratorOutput> {
  return orchestratorFlow(input);
}

const MAX_HISTORY_ITEMS = 5;

export async function loadRecentUserAiHistory(
  userId: string,
  db: any = adminDb,
  limitCount = MAX_HISTORY_ITEMS
): Promise<string> {
  if (!userId) return "";
  const bounded = Math.min(Math.max(limitCount, 1), MAX_HISTORY_ITEMS);
  try {
    let ref = db.collection('users').doc(userId).collection('ai_history');
    if (typeof ref.orderBy === 'function') {
      ref = ref.orderBy('createdAt', 'desc');
    }
    if (typeof ref.limit === 'function') {
      ref = ref.limit(bounded);
    }
    const snap = await ref.get();
    const lines = (snap?.docs ?? [])
      .map((d: any) => {
        const data = d.data?.() ?? {};
        const msg = data.original_message || data.snippet;
        const summary = data.summary;
        if (msg && summary) return `- Prior request: "${msg}" -> Summary: ${summary}`;
        if (msg) return `- Prior memory: ${msg}`;
        return null;
      })
      .filter(Boolean)
      .reverse();
    return lines.join('\n');
  } catch (e) {
    console.warn("[Orchestrator] Failed to load recent ai_history:", e);
    return "";
  }
}

const orchestratorFlow = ai.defineFlow(
  {
    name: 'orchestratorFlow',
    inputSchema: OrchestratorInputSchema,
    outputSchema: OrchestratorOutputSchema,
  },
  async (input) => {
    // 0. LOAD BOUNDED EPISODIC HISTORY FOR THIS USER
    const priorHistory = await loadRecentUserAiHistory(input.userId);
    const enrichedMessage = priorHistory
      ? `${input.message}\n\nRecent user history (bounded to ${MAX_HISTORY_ITEMS}):\n${priorHistory}`
      : input.message;

    // 1. HANDLE & SPLIT
    const { output: tasks } = await orchestratorBrainPrompt(enrichedMessage);
    if (!tasks) throw new Error("Orchestrator failed to split tasks.");

    // 2. TRANSFORM (Parallel Agent Execution)
    const [logicRes, researchRes, creativeRes] = await Promise.all([
      benjaminPrompt(tasks.logicTask),
      harperPrompt(tasks.researchTask),
      lucasPrompt(tasks.creativeTask)
    ]);

    // 3. MERGE
    const { output: finalResult } = await mergerPrompt({
      logic: logicRes.output || "N/A",
      research: researchRes.output || "N/A",
      creative: creativeRes.output || "N/A",
      originalMessage: input.message
    });

    if (!finalResult) throw new Error("Merger failed to generate output.");

    // 4. DELIVER (Store & Return)
    try {
      const historyRef = adminDb.collection('users').doc(input.userId).collection('ai_history').doc();
      await historyRef.set({
        id: historyRef.id,
        original_message: input.message,
        ...finalResult,
        createdAt: FieldValue.serverTimestamp(),
      });
    } catch (e) {
      console.error("[Orchestrator] Failed to save to history:", e);
    }

    return finalResult;
  }
);
