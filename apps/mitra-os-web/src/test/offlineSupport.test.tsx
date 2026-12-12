import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import type { Request, Response } from 'express';
import { createSupportTicketHandler } from '../../server/supportTickets';
import { SUPPORT_CONFIG, getWhatsAppSupportUrl } from '../../lib/supportConfig';
import Contact from '../../components/Contact';
import Layout from '../../components/Layout';
import { OfflineSyncProvider } from '../../hooks/useOfflineSync';
import { AuthSessionProvider } from '../../contexts/AuthSessionContext';

vi.mock('../../firebase', () => ({
  db: {},
  auth: { currentUser: null },
}));

vi.mock('firebase/auth', async () => {
  const actual = await vi.importActual<typeof import('firebase/auth')>('firebase/auth');
  return {
    ...actual,
    onAuthStateChanged: vi.fn((_auth, cb) => {
      cb(null);
      return () => {};
    }),
    signOut: vi.fn(() => Promise.resolve()),
  };
});

vi.mock('firebase/firestore', async () => {
  const actual = await vi.importActual<typeof import('firebase/firestore')>('firebase/firestore');
  return {
    ...actual,
    collection: vi.fn(() => ({ id: 'support_tickets' })),
    doc: vi.fn(() => ({ id: 'mock-ticket-123' })),
    setDoc: vi.fn(() => Promise.resolve()),
    serverTimestamp: vi.fn(() => 'MOCK_TS'),
    waitForPendingWrites: vi.fn(() => Promise.resolve()),
  };
});

function createMockRes() {
  const res: Partial<Response> & { statusCode: number; body: unknown; headers: Record<string, string> } = {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader(name: string, value: string | number | readonly string[]) {
      this.headers[name] = String(value);
      return this as Response;
    },
    status(code: number) {
      this.statusCode = code;
      return this as Response;
    },
    json(payload: unknown) {
      this.body = payload;
      return this as Response;
    },
  };
  return res;
}

describe('POST /api/support-tickets handler', () => {
  it('validates input with zod and rejects invalid payloads with 400', async () => {
    const notifyTeam = vi.fn().mockResolvedValue(undefined);
    const handler = createSupportTicketHandler({ notifyTeam });

    const req = {
      body: { name: 'A', phone: '123', message: 'hi' },
      headers: {},
      ip: '127.0.0.1',
    } as unknown as Request;
    const res = createMockRes();

    await handler(req, res as Response);

    expect(res.statusCode).toBe(400);
    expect((res.body as { success: boolean; error: string }).success).toBe(false);
    expect((res.body as { error: string }).error).toBeTruthy();
    expect(notifyTeam).not.toHaveBeenCalled();
  });

  it('persists valid ticket payload, notifies team, and returns 201', async () => {
    const notifyTeam = vi.fn().mockResolvedValue(undefined);
    const handler = createSupportTicketHandler({ notifyTeam });

    const req = {
      body: {
        name: 'Sharma Kirana',
        phone: '+91 98765 43210',
        message: 'Need help connecting WhatsApp catalog',
        source: 'dashboard_drawer',
        ticketId: 'TKT-TEST-1',
      },
      headers: {},
      ip: '10.0.0.1',
    } as unknown as Request;
    const res = createMockRes();

    await handler(req, res as Response);

    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({
      success: true,
      ticketId: 'TKT-TEST-1',
      status: 'received',
      notified: true,
    });
    expect(notifyTeam).toHaveBeenCalledTimes(1);
  });

  it('enforces per-IP rate limiting with 429', async () => {
    const notifyTeam = vi.fn().mockResolvedValue(undefined);
    const handler = createSupportTicketHandler({ maxRequestsPerWindow: 2, windowMs: 60_000, notifyTeam });

    const makeReq = () =>
      ({
        body: {
          name: 'Sharma Kirana',
          phone: '+91 98765 43210',
          message: 'Rate limit test message',
        },
        headers: {},
        ip: '192.168.1.50',
      }) as unknown as Request;

    const r1 = createMockRes();
    const r2 = createMockRes();
    const r3 = createMockRes();

    await handler(makeReq(), r1 as Response);
    await handler(makeReq(), r2 as Response);
    await handler(makeReq(), r3 as Response);

    expect(r1.statusCode).toBe(201);
    expect(r2.statusCode).toBe(201);
    expect(r3.statusCode).toBe(429);
    expect(r3.headers['Retry-After']).toBeTruthy();
  });

  it('returns 500 error instead of faking success when alert dispatch fails', async () => {
    const notifyTeam = vi.fn().mockRejectedValue(new Error('Webhook unreachable'));
    const handler = createSupportTicketHandler({ notifyTeam });

    const req = {
      body: {
        name: 'Sharma Kirana',
        phone: '+91 98765 43210',
        message: 'Alert failure test message',
      },
      headers: {},
      ip: '10.0.0.99',
    } as unknown as Request;
    const res = createMockRes();

    await handler(req, res as Response);

    expect(res.statusCode).toBe(500);
    expect((res.body as { success: boolean }).success).toBe(false);
  });
});

describe('Two-way WhatsApp support configuration', () => {
  it('builds a wa.me two-way chat URL with prefilled message', () => {
    const url = getWhatsAppSupportUrl('Need billing help');
    expect(url).toContain(`https://wa.me/${SUPPORT_CONFIG.whatsappDigits}`);
    expect(url).toContain('text=Need%20billing%20help');
    expect(url).not.toContain('whatsapp.com/channel');
  });
});

describe('Contact page two-way support and real form submission', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  it('links to two-way WhatsApp chat and submits to /api/leads', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          leadId: 'DM-20261211-SUP01',
          referenceId: 'DM-20261211-SUP01',
          webhookStatus: 'delivered',
          message: 'Saved',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    );

    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={['/contact']}>
          <OfflineSyncProvider>
            <Contact />
          </OfflineSyncProvider>
        </MemoryRouter>
      </HelmetProvider>
    );

    const waLink = screen.getByRole('link', { name: /Chat with DukaanMitra/i });
    expect(waLink.getAttribute('href')).toContain('https://wa.me/916393741171');

    fireEvent.change(screen.getByLabelText('Your Name'), {
      target: { value: 'Sharma Kirana' },
    });
    fireEvent.change(screen.getByLabelText('WhatsApp Number'), {
      target: { value: '+91 98765 43210' },
    });
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'Need help with WhatsApp catalog setup' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send Request/i }));

    await waitFor(() => {
      expect(screen.getByText(/Request Confirmed!/i)).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/leads',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('displays error alert when lead submission fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'Invalid phone number' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={['/contact']}>
          <OfflineSyncProvider>
            <Contact />
          </OfflineSyncProvider>
        </MemoryRouter>
      </HelmetProvider>
    );

    fireEvent.change(screen.getByLabelText('Your Name'), {
      target: { value: 'Sharma Kirana' },
    });
    fireEvent.change(screen.getByLabelText('WhatsApp Number'), {
      target: { value: '123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send Request/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });
  });
});

describe('Authenticated Layout offline banner and Help & Support drawer', () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  it('renders Help & Support in both desktop sidebar and mobile drawer and opens SupportDrawer', () => {
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AuthSessionProvider>
          <OfflineSyncProvider>
            <Layout isAdmin={false} storeId="sharma-kirana-demo">
              <div>Dashboard Content</div>
            </Layout>
          </OfflineSyncProvider>
        </AuthSessionProvider>
      </MemoryRouter>
    );

    // Desktop sidebar button is always rendered
    const desktopHelpButton = screen.getByRole('button', { name: /Help & Support/i });
    expect(desktopHelpButton.id).toBe('open-help-btn');

    // Open mobile navigation drawer (Radix Drawer mounts content on open and hides background from AT)
    fireEvent.click(screen.getByRole('button', { name: /Open navigation menu/i }));

    const mobileHelpButton = screen.getByRole('button', { name: /Help & Support/i });
    expect(mobileHelpButton).toBeTruthy();
    expect(mobileHelpButton).not.toBe(desktopHelpButton);

    // Click the mobile drawer Help & Support button to close nav drawer and open SupportDrawer
    fireEvent.click(mobileHelpButton);

    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText(/Two-Way WhatsApp Support/i)).toBeTruthy();
    const chatLink = screen.getByRole('link', { name: /Chat on WhatsApp/i });
    expect(chatLink.getAttribute('href')).toContain('https://wa.me/916393741171');
    const callLink = screen.getByRole('link', { name: /Call \+91 63937 41171/i });
    expect(callLink.getAttribute('href')).toBe('tel:+916393741171');
  });

  it('displays the offline status banner when browser goes offline', async () => {
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AuthSessionProvider>
          <OfflineSyncProvider>
            <Layout isAdmin={false} storeId="sharma-kirana-demo">
              <div>Dashboard Content</div>
            </Layout>
          </OfflineSyncProvider>
        </AuthSessionProvider>
      </MemoryRouter>
    );

    expect(screen.queryByText(/Offline mode active/i)).toBeNull();

    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    fireEvent(window, new Event('offline'));

    await waitFor(() => {
      expect(screen.getByText(/Offline mode active/i)).toBeTruthy();
    });
  });
});
