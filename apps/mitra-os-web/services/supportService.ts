import { collection, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { z } from 'zod';
import { auth, db } from '../firebase';

export const supportFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Please enter your name or shop name (at least 2 characters).')
    .max(120, 'Name must be 120 characters or fewer.'),
  phone: z
    .string()
    .trim()
    .regex(/^[+\d\s()-]{7,20}$/, 'Please enter a valid WhatsApp or phone number.'),
  message: z
    .string()
    .trim()
    .min(5, 'Please enter a message (at least 5 characters).')
    .max(2000, 'Message must be 2000 characters or fewer.'),
  source: z.enum(['contact_page', 'dashboard_drawer', 'marketing_site']).optional().default('contact_page'),
  storeId: z.string().trim().max(128).optional(),
});

export type SupportFormInput = z.infer<typeof supportFormSchema>;

export interface SupportTicketSubmissionResult {
  ticketId: string;
  status: 'received' | 'queued_offline';
  notified: boolean;
}

interface PendingNotification {
  ticketId: string;
  name: string;
  phone: string;
  message: string;
  source: 'contact_page' | 'dashboard_drawer' | 'marketing_site';
  storeId?: string;
}

const PENDING_NOTIFICATIONS_KEY = 'dm_pending_support_notifications';

function readPendingNotifications(): PendingNotification[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PENDING_NOTIFICATIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writePendingNotifications(items: PendingNotification[]): void {
  if (typeof window === 'undefined') return;
  try {
    if (items.length === 0) {
      window.localStorage.removeItem(PENDING_NOTIFICATIONS_KEY);
    } else {
      window.localStorage.setItem(PENDING_NOTIFICATIONS_KEY, JSON.stringify(items));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function getPendingSupportNotificationCount(): number {
  return readPendingNotifications().length;
}

export async function flushPendingSupportNotifications(): Promise<number> {
  if (typeof window === 'undefined' || !navigator.onLine) return 0;
  const pending = readPendingNotifications();
  if (pending.length === 0) return 0;

  const remaining: PendingNotification[] = [];
  let flushed = 0;

  for (const item of pending) {
    try {
      const response = await fetch('/api/support-tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
      });
      if (response.ok || response.status === 400) {
        flushed += 1;
      } else {
        remaining.push(item);
      }
    } catch {
      remaining.push(item);
    }
  }

  writePendingNotifications(remaining);
  return flushed;
}

export async function submitSupportTicket(
  input: SupportFormInput
): Promise<SupportTicketSubmissionResult> {
  const parsed = supportFormSchema.safeParse(input);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new Error(firstIssue?.message || 'Please check the form fields and try again.');
  }

  const data = parsed.data;
  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const ticketRef = db ? doc(collection(db, 'support_tickets')) : null;
  const ticketId = ticketRef?.id || `ticket_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const currentUserUid = auth.currentUser?.uid ?? null;

  const firestorePayload = {
    ticketId,
    name: data.name,
    phone: data.phone,
    message: data.message,
    source: data.source,
    storeId: data.storeId || null,
    userUid: currentUserUid,
    status: isOffline ? 'queued_offline' : 'open',
    createdAt: serverTimestamp(),
    clientCreatedAt: new Date().toISOString(),
  };

  // Start Firestore write immediately when Firestore is enabled so IndexedDB local cache records it right away.
  const writePromise = ticketRef
    ? setDoc(ticketRef, firestorePayload).catch((err) => {
        console.warn('Firestore support_tickets write error:', err);
        return err;
      })
    : Promise.resolve();

  if (isOffline) {
    const pending = readPendingNotifications();
    pending.push({
      ticketId,
      name: data.name,
      phone: data.phone,
      message: data.message,
      source: data.source,
      storeId: data.storeId,
    });
    writePendingNotifications(pending);

    return {
      ticketId,
      status: 'queued_offline',
      notified: false,
    };
  }

  // Online path: notify backend team alert endpoint and verify real server response
  let response: Response;
  try {
    response = await fetch('/api/support-tickets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ticketId,
        name: data.name,
        phone: data.phone,
        message: data.message,
        source: data.source,
        storeId: data.storeId,
      }),
    });
  } catch {
    // Network dropped mid-request: keep ticket queued locally in Firestore + localStorage
    const pending = readPendingNotifications();
    pending.push({
      ticketId,
      name: data.name,
      phone: data.phone,
      message: data.message,
      source: data.source,
      storeId: data.storeId,
    });
    writePendingNotifications(pending);

    return {
      ticketId,
      status: 'queued_offline',
      notified: false,
    };
  }

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      body?.error || `Failed to submit support ticket (HTTP ${response.status}). Please try again.`
    );
  }

  // Wait briefly for Firestore write without blocking forever on slow connections
  await Promise.race([
    writePromise,
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]);

  return {
    ticketId: body.ticketId || ticketId,
    status: 'received',
    notified: Boolean(body.notified ?? true),
  };
}
