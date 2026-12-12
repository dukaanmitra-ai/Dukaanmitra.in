import { captureAttribution, getAnalyticsUtmParams, type UtmParams } from './utm';

export type AnalyticsPrimitive = string | number | boolean;

export type AnalyticsEventParams = Record<string, AnalyticsPrimitive | undefined>;

export interface AnalyticsEventMap {
  page_view: {
    page_path: string;
    page_location: string;
    page_title?: string;
  };
  button_click: {
    button_id: string;
    source?: string;
    label?: string;
  };
  form_submission: {
    form_id: string;
    has_message?: boolean;
    source?: string;
  };
  whatsapp_contact: {
    source: string;
    plan?: string;
  };
  whatsapp_message_sent: {
    store_id: string;
  };
  payment_initiated: {
    plan_name: string;
    amount: number;
  };
  payment_success: {
    plan_name: string;
    amount: number;
    order_id?: string;
    payment_id?: string;
  };
  payment_verification_failed: {
    plan_name: string;
    amount: number;
    error: string;
  };
  payment_verification_error: {
    plan_name: string;
    amount: number;
    error: string;
  };
  payment_failed: {
    plan_name: string;
    amount: number;
    error_code?: string;
    error_description?: string;
  };
  payment_initialization_error: {
    plan_name: string;
    amount: number;
    error: string;
  };
  auth_login: {
    method: 'google_popup' | 'google_redirect' | 'email';
    source: 'auth_modal' | 'login_page';
  };
  auth_signup: {
    method: 'google_popup' | 'email';
    source: 'auth_modal' | 'login_page';
  };
  auth_error: {
    method: 'google_popup' | 'google_redirect' | 'email' | 'demo' | 'password_reset';
    source: 'auth_modal' | 'login_page';
    error_code: string;
  };
  demo_login: {
    role: 'merchant' | 'superadmin';
    source: 'auth_modal' | 'login_page';
  };
  social_share: {
    platform: string;
    slug: string;
    url: string;
  };
}

export type AnalyticsEventName = keyof AnalyticsEventMap;

export type GtagFn = (
  command: 'js' | 'config' | 'event' | 'set' | 'consent',
  targetOrEvent: string | Date,
  params?: Record<string, unknown>,
) => void;

export interface LinkedInTrackFn {
  (action: 'track', payload: { conversion_id: number }): void;
  q?: Array<[string, { conversion_id: number }]>;
}

declare global {
  interface Window {
    dataLayer?: Array<IArguments | Record<string, unknown>>;
    gtag?: GtagFn;
    _linkedin_data_partner_ids?: string[];
    lintrk?: LinkedInTrackFn;
  }
}

export interface AnalyticsConfig {
  gaMeasurementId?: string;
  linkedinPartnerId?: string;
  linkedinConversionIdLead?: string;
  linkedinConversionIdSignup?: string;
}

const GA4_SCRIPT_SELECTOR = 'script[data-analytics-loader="ga4"]';
const LINKEDIN_SCRIPT_SELECTOR = 'script[data-analytics-loader="linkedin"]';
const LINKEDIN_INSIGHT_SRC = 'https://snap.licdn.com/li.lms-analytics/insight.min.js';

let activeConfig: AnalyticsConfig | null = null;
let ga4Initialized = false;
let linkedinInitialized = false;

function readEnvConfig(): AnalyticsConfig {
  const env = import.meta.env as Record<string, string | undefined>;
  return {
    gaMeasurementId: env.VITE_GA_MEASUREMENT_ID?.trim() || undefined,
    linkedinPartnerId: env.VITE_LINKEDIN_PARTNER_ID?.trim() || undefined,
    linkedinConversionIdLead: env.VITE_LINKEDIN_CONVERSION_ID_LEAD?.trim() || undefined,
    linkedinConversionIdSignup: env.VITE_LINKEDIN_CONVERSION_ID_SIGNUP?.trim() || undefined,
  };
}

function getConfig(): AnalyticsConfig {
  return activeConfig ?? readEnvConfig();
}

export function ensureGtagQueue(): GtagFn | null {
  if (typeof window === 'undefined') {
    return null;
  }

  window.dataLayer = window.dataLayer || [];
  if (typeof window.gtag !== 'function') {
    window.gtag = function gtag() {
      // GA4 gtag.js requires pushing the arguments object to dataLayer
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer?.push(arguments);
    };
  }

  return window.gtag;
}

export function ensureLinkedInQueue(): LinkedInTrackFn | null {
  if (typeof window === 'undefined') {
    return null;
  }

  if (typeof window.lintrk !== 'function') {
    const queueFn: LinkedInTrackFn = (action, payload) => {
      queueFn.q = queueFn.q || [];
      queueFn.q.push([action, payload]);
    };
    queueFn.q = [];
    window.lintrk = queueFn;
  }

  return window.lintrk;
}

function injectGa4Script(measurementId: string): void {
  if (typeof document === 'undefined' || ga4Initialized) {
    return;
  }

  const gtag = ensureGtagQueue();
  const existing =
    document.querySelector(GA4_SCRIPT_SELECTOR) ||
    document.querySelector(`script[src*="googletagmanager.com/gtag/js?id=${measurementId}"]`);

  if (!existing) {
    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
    script.setAttribute('data-analytics-loader', 'ga4');
    script.onerror = () => {
      // Gracefully ignore ad-blocker or offline script failures
    };
    document.head.appendChild(script);
  }

  gtag?.('js', new Date());
  gtag?.('config', measurementId, { send_page_view: false });
  ga4Initialized = true;
}

function injectLinkedInScript(partnerId: string): void {
  if (typeof document === 'undefined' || typeof window === 'undefined' || linkedinInitialized) {
    return;
  }

  window._linkedin_data_partner_ids = window._linkedin_data_partner_ids || [];
  if (!window._linkedin_data_partner_ids.includes(partnerId)) {
    window._linkedin_data_partner_ids.push(partnerId);
  }

  ensureLinkedInQueue();

  const existing =
    document.querySelector(LINKEDIN_SCRIPT_SELECTOR) ||
    document.querySelector(`script[src="${LINKEDIN_INSIGHT_SRC}"]`);

  if (!existing) {
    const script = document.createElement('script');
    script.async = true;
    script.src = LINKEDIN_INSIGHT_SRC;
    script.setAttribute('data-analytics-loader', 'linkedin');
    script.onerror = () => {
      // Gracefully ignore ad-blocker or offline script failures
    };
    document.head.appendChild(script);
  }

  linkedinInitialized = true;
}

export function initAnalytics(overrideConfig?: AnalyticsConfig): void {
  if (typeof window === 'undefined') {
    return;
  }

  const config = overrideConfig ?? readEnvConfig();
  activeConfig = config;

  // Capture initial UTM attribution on first bootstrap
  captureAttribution();

  // Always prepare the safe gtag queue so early trackEvent calls are never dropped
  ensureGtagQueue();

  if (config.gaMeasurementId) {
    injectGa4Script(config.gaMeasurementId);
  }

  if (config.linkedinPartnerId) {
    injectLinkedInScript(config.linkedinPartnerId);
  }
}

function resolveLinkedInConversionId(
  eventName: AnalyticsEventName,
  config: AnalyticsConfig,
): number | null {
  let rawId: string | undefined;

  if (eventName === 'form_submission' || eventName === 'whatsapp_contact') {
    rawId = config.linkedinConversionIdLead;
  } else if (eventName === 'auth_signup') {
    rawId = config.linkedinConversionIdSignup;
  }

  if (!rawId || !/^\d+$/.test(rawId)) {
    return null;
  }

  return Number(rawId);
}

function buildEnrichedParams(
  params?: AnalyticsEventParams,
): Record<string, AnalyticsPrimitive> {
  const utmParams: UtmParams = getAnalyticsUtmParams();
  const merged: Record<string, AnalyticsPrimitive> = {};

  for (const [key, value] of Object.entries(utmParams)) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }

  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        merged[key] = value;
      }
    }
  }

  return merged;
}

export function trackAnalyticsEvent<E extends AnalyticsEventName>(
  eventName: E,
  params?: AnalyticsEventMap[E],
): void {
  if (typeof window === 'undefined') {
    return;
  }

  const config = getConfig();
  const enrichedParams = buildEnrichedParams(params as AnalyticsEventParams | undefined);

  try {
    const gtag = ensureGtagQueue();
    gtag?.('event', eventName, enrichedParams);
  } catch {
    // Analytics errors must never disrupt user flows
  }

  try {
    const conversionId = resolveLinkedInConversionId(eventName, config);
    if (conversionId !== null) {
      const lintrk = window.lintrk ?? (config.linkedinPartnerId ? ensureLinkedInQueue() : null);
      lintrk?.('track', { conversion_id: conversionId });
    }
  } catch {
    // LinkedIn pixel errors must never disrupt user flows
  }
}

export function trackPageView(pathname: string, search: string, title?: string): void {
  if (typeof window === 'undefined') {
    return;
  }

  captureAttribution({ pathname, search });

  const config = getConfig();
  const pagePath = `${pathname}${search || ''}`;
  const pageTitle = title ?? (typeof document !== 'undefined' ? document.title : '');
  const enrichedParams = buildEnrichedParams({
    page_path: pagePath,
    page_location: window.location.href,
    page_title: pageTitle || undefined,
  });

  try {
    const gtag = ensureGtagQueue();
    if (config.gaMeasurementId) {
      gtag?.('event', 'page_view', {
        ...enrichedParams,
        send_to: config.gaMeasurementId,
      });
    }
  } catch {
    // Ignore analytics errors
  }
}

export function _resetAnalyticsForTests(): void {
  activeConfig = null;
  ga4Initialized = false;
  linkedinInitialized = false;
}
