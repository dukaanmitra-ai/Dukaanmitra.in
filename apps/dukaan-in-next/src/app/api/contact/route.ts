import crypto from 'crypto';
import { NextResponse } from 'next/server';
import Mailgun from 'mailgun.js';
import formData from 'form-data';
import { z } from 'zod';

const attributionTouchSchema = z.object({
  utm_source: z.string().max(200).optional(),
  utm_medium: z.string().max(200).optional(),
  utm_campaign: z.string().max(200).optional(),
  utm_content: z.string().max(200).optional(),
  utm_term: z.string().max(200).optional(),
  li_fat_id: z.string().max(200).optional(),
  landing_path: z.string().max(500).optional(),
  referrer: z.string().max(500).optional(),
  captured_at: z.string().max(100).optional(),
});

const contactSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email(),
  phone: z.string().trim().max(25).optional(),
  subject: z.string().trim().min(5).max(200),
  message: z.string().trim().min(10).max(1000),
  planInterest: z.string().trim().max(100).optional(),
  sourceRoute: z.string().trim().max(200).optional(),
  utm: z.record(z.string()).optional(),
  utm_source: z.string().max(200).optional(),
  utm_medium: z.string().max(200).optional(),
  utm_campaign: z.string().max(200).optional(),
  utm_content: z.string().max(200).optional(),
  utm_term: z.string().max(200).optional(),
  li_fat_id: z.string().max(200).optional(),
  landing_path: z.string().max(500).optional(),
  referrer: z.string().max(500).optional(),
  attribution: z
    .object({
      utm_source: z.string().max(200).optional(),
      utm_medium: z.string().max(200).optional(),
      utm_campaign: z.string().max(200).optional(),
      utm_content: z.string().max(200).optional(),
      utm_term: z.string().max(200).optional(),
      li_fat_id: z.string().max(200).optional(),
      landing_path: z.string().max(500).optional(),
      referrer: z.string().max(500).optional(),
      first_touch: attributionTouchSchema.optional(),
      last_touch: attributionTouchSchema.optional(),
    })
    .optional(),
  website: z.string().optional(), // Hidden honeypot
});

const RATE_LIMIT_MAX = 10;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const rateBuckets = new Map<string, number[]>();

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTouchLines(label: string, touch?: z.infer<typeof attributionTouchSchema>): string[] {
  if (!touch) return [];
  const pairs: Array<[string, string | undefined]> = [
    ['utm_source', touch.utm_source],
    ['utm_medium', touch.utm_medium],
    ['utm_campaign', touch.utm_campaign],
    ['utm_content', touch.utm_content],
    ['utm_term', touch.utm_term],
    ['li_fat_id', touch.li_fat_id],
    ['landing_path', touch.landing_path],
    ['referrer', touch.referrer],
    ['captured_at', touch.captured_at],
  ];
  const populated = pairs.filter(([, val]) => Boolean(val));
  if (populated.length === 0) return [];
  return [
    `${label}:`,
    ...populated.map(([key, val]) => `  - ${key}: ${val}`),
  ];
}

function checkIpRateLimit(ip: string): boolean {
  const now = Date.now();
  const timestamps = (rateBuckets.get(ip) ?? []).filter(
    (ts) => now - ts < RATE_LIMIT_WINDOW_MS
  );
  if (timestamps.length >= RATE_LIMIT_MAX) {
    rateBuckets.set(ip, timestamps);
    return false;
  }
  timestamps.push(now);
  rateBuckets.set(ip, timestamps);
  return true;
}

function signWebhookPayload(rawBody: string, timestamp: string, secret: string): string {
  const digest = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  return `sha256=${digest}`;
}

function generateLeadId(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `DM-${y}${m}${d}-${rand}`;
}

async function dispatchToN8n(leadPayload: Record<string, unknown>): Promise<{
  delivered: boolean;
  error?: string;
}> {
  const webhookUrl = process.env.N8N_LEAD_WEBHOOK_URL;
  if (!webhookUrl) {
    return { delivered: false, error: 'N8N_LEAD_WEBHOOK_URL is not configured' };
  }

  const timestamp = new Date().toISOString();
  const rawBody = JSON.stringify({
    event: 'lead.created',
    timestamp,
    data: leadPayload,
  });

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-DukaanMitra-Event': 'lead.created',
    'X-DukaanMitra-Timestamp': timestamp,
  };

  if (process.env.N8N_WEBHOOK_SECRET) {
    headers['X-DukaanMitra-Signature'] = signWebhookPayload(
      rawBody,
      timestamp,
      process.env.N8N_WEBHOOK_SECRET
    );
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers,
        body: rawBody,
        signal: controller.signal,
      });
      if (res.ok) {
        return { delivered: true };
      }
      const errText = await res.text().catch(() => '');
      return {
        delivered: false,
        error: `n8n responded with HTTP ${res.status}${errText ? `: ${errText.slice(0, 200)}` : ''}`,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      delivered: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function sendOptionalMailgunEmail(params: {
  name: string;
  email: string;
  subject: string;
  message: string;
  leadId: string;
  attributionTextBlock: string;
  attributionHtmlBlock: string;
}): Promise<{ sent: boolean; skipped?: boolean; error?: string }> {
  const {
    MAILGUN_API_KEY,
    MAILGUN_DOMAIN,
    CONTACT_EMAIL_RECIPIENT,
    MAILGUN_FROM_EMAIL,
  } = process.env;

  if (!MAILGUN_API_KEY || !MAILGUN_DOMAIN || !CONTACT_EMAIL_RECIPIENT || !MAILGUN_FROM_EMAIL) {
    return { sent: false, skipped: true };
  }

  try {
    const mailgun = new Mailgun(formData);
    const mg = mailgun.client({ username: 'api', key: MAILGUN_API_KEY });

    await mg.messages.create(MAILGUN_DOMAIN, {
      from: MAILGUN_FROM_EMAIL,
      to: [CONTACT_EMAIL_RECIPIENT],
      subject: `New DukaanMitra Contact Form [${params.leadId}]: ${params.subject}`,
      text: `Lead ID: ${params.leadId}\nYou have a new message from ${params.name} (${params.email}):\n\n${params.message}${params.attributionTextBlock}`,
      html: `
        <div style="font-family: sans-serif; line-height: 1.6;">
          <h2>New Contact Form Submission (${escapeHtml(params.leadId)})</h2>
          <p><strong>Name:</strong> ${escapeHtml(params.name)}</p>
          <p><strong>Email:</strong> <a href="mailto:${escapeHtml(params.email)}">${escapeHtml(params.email)}</a></p>
          <p><strong>Subject:</strong> ${escapeHtml(params.subject)}</p>
          <hr>
          <h3>Message:</h3>
          <p>${escapeHtml(params.message).replace(/\n/g, '<br>')}</p>
          ${params.attributionHtmlBlock}
        </div>
      `,
      'h:Reply-To': params.email,
    });

    return { sent: true };
  } catch (err) {
    return {
      sent: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function POST(request: Request) {
  try {
    const forwardedFor = request.headers.get('x-forwarded-for');
    const clientIp = forwardedFor ? forwardedFor.split(',')[0].trim() : 'unknown';

    if (!checkIpRateLimit(clientIp)) {
      return NextResponse.json(
        { message: 'Too many requests. Please wait a few minutes and try again.' },
        { status: 429 }
      );
    }

    const body = await request.json();

    // Reject honeypot spam silently without forwarding
    if (typeof body?.website === 'string' && body.website.trim().length > 0) {
      return NextResponse.json({ message: 'Submission rejected.' }, { status: 400 });
    }

    const validatedData = contactSchema.parse(body);
    const {
      name,
      email,
      phone,
      subject,
      message,
      planInterest,
      sourceRoute,
      utm,
      utm_source,
      utm_medium,
      utm_campaign,
      utm_content,
      utm_term,
      li_fat_id,
      landing_path,
      referrer,
      attribution,
    } = validatedData;

    const firstTouch = attribution?.first_touch;
    const lastTouch =
      attribution?.last_touch ??
      (utm_source || utm_medium || utm_campaign || utm_content || utm_term || li_fat_id || landing_path || referrer
        ? {
            utm_source,
            utm_medium,
            utm_campaign,
            utm_content,
            utm_term,
            li_fat_id,
            landing_path,
            referrer,
          }
        : undefined);

    const attributionTextLines = [
      ...formatTouchLines('First Touch', firstTouch),
      ...formatTouchLines('Last Touch', lastTouch),
    ];

    const attributionTextBlock =
      attributionTextLines.length > 0
        ? `\n\n--- Attribution ---\n${attributionTextLines.join('\n')}`
        : '';

    const attributionHtmlBlock =
      attributionTextLines.length > 0
        ? `
          <hr>
          <h3>Campaign Attribution</h3>
          <pre style="background: #f4f4f5; padding: 12px; border-radius: 6px; font-size: 12px;">${escapeHtml(attributionTextLines.join('\n'))}</pre>
        `
        : '';

    const mergedUtm: Record<string, string> = {
      ...(utm || {}),
      ...(utm_source ? { utm_source } : {}),
      ...(utm_medium ? { utm_medium } : {}),
      ...(utm_campaign ? { utm_campaign } : {}),
      ...(utm_content ? { utm_content } : {}),
      ...(utm_term ? { utm_term } : {}),
      ...(li_fat_id ? { li_fat_id } : {}),
    };

    const leadId = generateLeadId();
    const createdAt = new Date().toISOString();

    const leadPayload = {
      leadId,
      name,
      email,
      phone: phone || null,
      subject,
      message,
      planInterest: planInterest || subject,
      sourceRoute: sourceRoute || '/dukaan-in-next/contact',
      ctaAction: 'contact_form',
      utm: mergedUtm,
      ...(attribution ? { attribution } : {}),
      createdAt,
    };

    // 1. Primary handoff: shared n8n lead webhook pipeline
    const n8nResult = await dispatchToN8n(leadPayload);

    // 2. Optional fallback: Mailgun email if configured (never fails when env vars are absent)
    const mailgunResult = await sendOptionalMailgunEmail({
      name,
      email,
      subject,
      message,
      leadId,
      attributionTextBlock,
      attributionHtmlBlock,
    });

    if (n8nResult.delivered || mailgunResult.sent) {
      return NextResponse.json(
        {
          success: true,
          leadId,
          referenceId: leadId,
          webhookStatus: n8nResult.delivered ? 'delivered' : 'pending_retry',
          message: 'Message sent successfully',
        },
        { status: 201 }
      );
    }

    console.error('Contact lead delivery failed on all configured channels:', {
      n8nError: n8nResult.error,
      mailgunError: mailgunResult.error,
      mailgunSkipped: mailgunResult.skipped,
    });

    return NextResponse.json(
      { message: 'Failed to deliver your message. Please try again later.' },
      { status: 500 }
    );
  } catch (error: unknown) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { message: 'Invalid input', errors: error.errors },
        { status: 400 }
      );
    }
    console.error('Contact route error:', error);
    return NextResponse.json(
      { message: 'Failed to send message' },
      { status: 500 }
    );
  }
}
