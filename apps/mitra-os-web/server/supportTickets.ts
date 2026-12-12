import type { Request, Response } from 'express';
import crypto from 'crypto';
import { z } from 'zod';

export const supportTicketSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Please enter your name or shop name (at least 2 characters).')
    .max(120, 'Name must be 120 characters or fewer.'),
  phone: z
    .string()
    .trim()
    .regex(/^[+\d\s()-]{7,20}$/, 'Please enter a valid WhatsApp or phone number (7-20 digits).'),
  message: z
    .string()
    .trim()
    .min(5, 'Please describe how we can help (at least 5 characters).')
    .max(2000, 'Message must be 2000 characters or fewer.'),
  source: z
    .enum(['contact_page', 'dashboard_drawer', 'marketing_site'])
    .optional()
    .default('contact_page'),
  storeId: z.string().trim().max(128).optional(),
  ticketId: z.string().trim().max(128).optional(),
});

export type SupportTicketInput = z.infer<typeof supportTicketSchema>;

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export interface SupportTicketHandlerOptions {
  maxRequestsPerWindow?: number;
  windowMs?: number;
  notifyTeam?: (ticket: SupportTicketInput & { ticketId: string; receivedAt: string }) => Promise<void>;
}

async function defaultNotifyTeam(ticket: SupportTicketInput & { ticketId: string; receivedAt: string }): Promise<void> {
  const webhookUrl = process.env.SUPPORT_WEBHOOK_URL;
  console.info('[SUPPORT_TICKET_ALERT]', JSON.stringify({
    ticketId: ticket.ticketId,
    name: ticket.name,
    phone: ticket.phone,
    source: ticket.source,
    storeId: ticket.storeId || null,
    receivedAt: ticket.receivedAt,
  }));

  if (webhookUrl) {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: `New DukaanMitra Support Ticket (${ticket.ticketId}) from ${ticket.name} (${ticket.phone}): ${ticket.message}`,
        ticket,
      }),
    });
    if (!response.ok) {
      throw new Error(`Support alert webhook failed with status ${response.status}`);
    }
  }
}

export function createSupportTicketHandler(options: SupportTicketHandlerOptions = {}) {
  const maxRequests = options.maxRequestsPerWindow ?? 5;
  const windowMs = options.windowMs ?? 15 * 60 * 1000;
  const notifyTeam = options.notifyTeam ?? defaultNotifyTeam;
  const rateLimitStore = new Map<string, RateLimitEntry>();

  return async function handleSupportTicket(req: Request, res: Response) {
    try {
      const forwardedFor = req.headers['x-forwarded-for'];
      const clientIp =
        (typeof forwardedFor === 'string' ? forwardedFor.split(',')[0].trim() : undefined) ||
        req.ip ||
        req.socket?.remoteAddress ||
        'unknown';

      const now = Date.now();
      const existing = rateLimitStore.get(clientIp);
      if (existing && now < existing.resetAt) {
        if (existing.count >= maxRequests) {
          const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
          res.setHeader('Retry-After', String(retryAfterSeconds));
          return res.status(429).json({
            success: false,
            error: 'Too many support requests from this device. Please wait a few minutes or chat on WhatsApp.',
          });
        }
        existing.count += 1;
      } else {
        rateLimitStore.set(clientIp, { count: 1, resetAt: now + windowMs });
      }

      const parsed = supportTicketSchema.safeParse(req.body);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        return res.status(400).json({
          success: false,
          error: firstIssue?.message || 'Invalid support ticket payload.',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      const ticketId = parsed.data.ticketId || `TKT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const receivedAt = new Date().toISOString();

      await notifyTeam({
        ...parsed.data,
        ticketId,
        receivedAt,
      });

      return res.status(201).json({
        success: true,
        ticketId,
        status: 'received',
        notified: true,
        receivedAt,
      });
    } catch (error) {
      console.error('Support ticket endpoint error:', error);
      return res.status(500).json({
        success: false,
        error: 'Unable to dispatch support alert right now. Please try again or reach us on WhatsApp.',
      });
    }
  };
}
