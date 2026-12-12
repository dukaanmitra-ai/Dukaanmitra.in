import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetAnalyticsForTests,
  initAnalytics,
  trackAnalyticsEvent,
  trackPageView,
} from '../../lib/analytics';
import { captureAttribution } from '../../lib/utm';

describe('First-party GA4 & LinkedIn analytics loader', () => {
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

  it('injects GA4 and LinkedIn Insight Tag asynchronously exactly once across repeated init calls', () => {
    const config = {
      gaMeasurementId: 'G-TEST123456',
      linkedinPartnerId: '7654321',
      linkedinConversionIdLead: '111111',
      linkedinConversionIdSignup: '222222',
    };

    // Simulate React StrictMode double-invoke
    initAnalytics(config);
    initAnalytics(config);

    const gaScripts = document.querySelectorAll('script[data-analytics-loader="ga4"]');
    const liScripts = document.querySelectorAll('script[data-analytics-loader="linkedin"]');

    expect(gaScripts).toHaveLength(1);
    expect(liScripts).toHaveLength(1);
    expect((gaScripts[0] as HTMLScriptElement).async).toBe(true);
    expect((gaScripts[0] as HTMLScriptElement).src).toContain(
      'https://www.googletagmanager.com/gtag/js?id=G-TEST123456',
    );
    expect((liScripts[0] as HTMLScriptElement).async).toBe(true);
    expect((liScripts[0] as HTMLScriptElement).src).toBe(
      'https://snap.licdn.com/li.lms-analytics/insight.min.js',
    );
    expect(window._linkedin_data_partner_ids).toEqual(['7654321']);
  });

  it('queues events in window.dataLayer before gtag.js loads without logging warnings', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    captureAttribution({
      pathname: '/',
      search: '?utm_source=linkedin&utm_medium=paid_social&utm_campaign=q1_b2b&li_fat_id=test123',
    });

    // Call trackAnalyticsEvent BEFORE initAnalytics / gtag.js load
    trackAnalyticsEvent('whatsapp_contact', { source: 'pricing_page', plan: 'Khata Basic' });

    expect(warnSpy).not.toHaveBeenCalled();
    expect(window.dataLayer).toBeDefined();
    expect(window.dataLayer?.length).toBeGreaterThan(0);

    const queuedArgs = Array.from(window.dataLayer![0] as IArguments);
    expect(queuedArgs[0]).toBe('event');
    expect(queuedArgs[1]).toBe('whatsapp_contact');
    expect(queuedArgs[2]).toEqual({
      source: 'pricing_page',
      plan: 'Khata Basic',
      utm_source: 'linkedin',
      utm_medium: 'paid_social',
      utm_campaign: 'q1_b2b',
      li_fat_id: 'test123',
    });

    warnSpy.mockRestore();
  });

  it('dispatches LinkedIn lintrk conversions for mapped lead and signup events', () => {
    initAnalytics({
      gaMeasurementId: 'G-TEST123456',
      linkedinPartnerId: '7654321',
      linkedinConversionIdLead: '111111',
      linkedinConversionIdSignup: '222222',
    });

    const lintrkSpy = vi.fn();
    window.lintrk = lintrkSpy;

    trackAnalyticsEvent('form_submission', { form_id: 'contact_form', has_message: true });
    trackAnalyticsEvent('whatsapp_contact', { source: 'contact_page' });
    trackAnalyticsEvent('auth_signup', { method: 'email', source: 'auth_modal' });
    trackAnalyticsEvent('button_click', { button_id: 'nav_cta' });

    expect(lintrkSpy).toHaveBeenCalledTimes(3);
    expect(lintrkSpy).toHaveBeenNthCalledWith(1, 'track', { conversion_id: 111111 });
    expect(lintrkSpy).toHaveBeenNthCalledWith(2, 'track', { conversion_id: 111111 });
    expect(lintrkSpy).toHaveBeenNthCalledWith(3, 'track', { conversion_id: 222222 });
  });

  it('emits SPA page_view events with persisted UTM parameters on route transitions', () => {
    initAnalytics({
      gaMeasurementId: 'G-TEST123456',
      linkedinPartnerId: '7654321',
    });

    const gtagSpy = vi.fn();
    window.gtag = gtagSpy;

    trackPageView('/', '?utm_source=linkedin&utm_campaign=q1_b2b&li_fat_id=test123', 'Home');
    trackPageView('/pricing', '', 'Pricing');

    expect(gtagSpy).toHaveBeenLastCalledWith(
      'event',
      'page_view',
      expect.objectContaining({
        page_path: '/pricing',
        page_title: 'Pricing',
        send_to: 'G-TEST123456',
        utm_source: 'linkedin',
        utm_campaign: 'q1_b2b',
        li_fat_id: 'test123',
      }),
    );
  });
});
