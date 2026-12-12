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
  name: z.string().min(2).max(100),
  email: z.string().email(),
  subject: z.string().min(5).max(200),
  message: z.string().min(10).max(1000),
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
});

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

export async function POST(request: Request) {
  const { MAILGUN_API_KEY, MAILGUN_DOMAIN, CONTACT_EMAIL_RECIPIENT, MAILGUN_FROM_EMAIL } = process.env;

  if (!MAILGUN_API_KEY || !MAILGUN_DOMAIN || !CONTACT_EMAIL_RECIPIENT || !MAILGUN_FROM_EMAIL) {
    console.error('Missing required environment variables for email sending with Mailgun.');
    return NextResponse.json(
      { message: 'Server is not configured for sending emails.' },
      { status: 500 }
    );
  }

  try {
    const body = await request.json();
    const validatedData = contactSchema.parse(body);
    const {
      name,
      email,
      subject,
      message,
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

    const mailgun = new Mailgun(formData);
    const mg = mailgun.client({ username: 'api', key: MAILGUN_API_KEY });

    const data = {
      from: MAILGUN_FROM_EMAIL,
      to: [CONTACT_EMAIL_RECIPIENT],
      subject: `New DukaanMitra Contact Form: ${subject}`,
      text: `You have a new message from ${name} (${email}):\n\n${message}${attributionTextBlock}`,
      html: `
        <div style="font-family: sans-serif; line-height: 1.6;">
          <h2>New Contact Form Submission</h2>
          <p><strong>Name:</strong> ${escapeHtml(name)}</p>
          <p><strong>Email:</strong> <a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></p>
          <p><strong>Subject:</strong> ${escapeHtml(subject)}</p>
          <hr>
          <h3>Message:</h3>
          <p>${escapeHtml(message).replace(/\n/g, '<br>')}</p>
          ${attributionHtmlBlock}
        </div>
      `,
      'h:Reply-To': email,
    };

    await mg.messages.create(MAILGUN_DOMAIN, data);

    return NextResponse.json(
      { message: 'Message sent successfully' },
      { status: 200 }
    );
  } catch (error: unknown) {
    if (error instanceof z.ZodError) {
        return NextResponse.json({ message: 'Invalid input', errors: error.errors }, { status: 400 });
    }
    console.error('Email sending error:', error);
    return NextResponse.json(
      { message: 'Failed to send message' },
      { status: 500 }
    );
  }
}
