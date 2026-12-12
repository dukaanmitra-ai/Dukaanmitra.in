import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import Contact from '../../components/Contact';
import { _resetAnalyticsForTests, initAnalytics } from '../../lib/analytics';
import { captureAttribution } from '../../lib/utm';

describe('Contact form analytics tracking', () => {
  beforeEach(() => {
    _resetAnalyticsForTests();
    window.localStorage.clear();
    window.sessionStorage.clear();
    document.head.innerHTML = '';
    delete window.dataLayer;
    delete window.gtag;
    delete window._linkedin_data_partner_ids;
    delete window.lintrk;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('emits form_submission with persisted UTMs and strips PII fields like shop_or_name', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      status: 201,
      json: async () => ({ id: 'inq_track_1', status: 'created' }),
    } as Response);

    captureAttribution({
      pathname: '/',
      search: '?utm_source=linkedin&utm_medium=paid_social&utm_campaign=q1_b2b&li_fat_id=test123',
    });

    initAnalytics({
      gaMeasurementId: 'G-TEST123456',
      linkedinPartnerId: '7654321',
      linkedinConversionIdLead: '987654',
    });

    render(
      <HelmetProvider>
        <Contact />
      </HelmetProvider>,
    );

    fireEvent.change(screen.getByPlaceholderText('Your Name or Shop Name'), {
      target: { value: 'Sharma Kirana Store' },
    });
    fireEvent.change(screen.getByPlaceholderText('WhatsApp Number'), {
      target: { value: '+91 9876543210' },
    });
    fireEvent.change(screen.getByPlaceholderText('How can we help you grow?'), {
      target: { value: 'Need help setting up WhatsApp billing' },
    });

    fireEvent.click(screen.getByRole('button', { name: /send request/i }));

    await waitFor(() => {
      const formEvents = (window.dataLayer || [])
        .map((entry) => Array.from(entry as IArguments))
        .filter((args) => args[0] === 'event' && args[1] === 'form_submission');
      expect(formEvents).toHaveLength(1);
    });

    const formEvents = (window.dataLayer || [])
      .map((entry) => Array.from(entry as IArguments))
      .filter((args) => args[0] === 'event' && args[1] === 'form_submission');

    expect(formEvents).toHaveLength(1);
    const payload = formEvents[0][2] as Record<string, unknown>;

    expect(payload).toEqual({
      form_id: 'contact_form',
      has_message: true,
      source: 'contact_page',
      utm_source: 'linkedin',
      utm_medium: 'paid_social',
      utm_campaign: 'q1_b2b',
      li_fat_id: 'test123',
    });
    expect(payload).not.toHaveProperty('shop_or_name');
    expect(JSON.stringify(payload)).not.toContain('Sharma');
    expect(JSON.stringify(payload)).not.toContain('9876543210');

    expect(window.lintrk?.q).toContainEqual(['track', { conversion_id: 987654 }]);
  });
});
