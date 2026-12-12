import { describe, expect, it, vi } from 'vitest';
import { validateAnalyticsEnv } from '../../lib/env';

describe('validateAnalyticsEnv', () => {
  it('accepts valid GA4 and LinkedIn IDs without warnings', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = validateAnalyticsEnv(
      {
        VITE_GA_MEASUREMENT_ID: 'G-ABC1234567',
        VITE_LINKEDIN_PARTNER_ID: '1234567',
        VITE_LINKEDIN_CONVERSION_ID_LEAD: '12345678',
        VITE_LINKEDIN_CONVERSION_ID_SIGNUP: '12345679',
      },
      'development',
    );

    expect(result).toEqual({
      VITE_GA_MEASUREMENT_ID: 'G-ABC1234567',
      VITE_LINKEDIN_PARTNER_ID: '1234567',
      VITE_LINKEDIN_CONVERSION_ID_LEAD: '12345678',
      VITE_LINKEDIN_CONVERSION_ID_SIGNUP: '12345679',
    });
    expect(warnSpy).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  it('warns when analytics variables are missing in development without throwing', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = validateAnalyticsEnv({}, 'development');

    expect(result).toEqual({
      VITE_GA_MEASUREMENT_ID: undefined,
      VITE_LINKEDIN_PARTNER_ID: undefined,
      VITE_LINKEDIN_CONVERSION_ID_LEAD: undefined,
      VITE_LINKEDIN_CONVERSION_ID_SIGNUP: undefined,
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);

    warnSpy.mockRestore();
  });

  it('rejects invalid GA4 measurement ID format', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() =>
      validateAnalyticsEnv({ VITE_GA_MEASUREMENT_ID: 'UA-12345-1' }, 'development'),
    ).toThrow(/Invalid analytics environment variables/);

    errorSpy.mockRestore();
  });

  it('rejects non-numeric LinkedIn Partner ID', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() =>
      validateAnalyticsEnv({ VITE_LINKEDIN_PARTNER_ID: 'linkedin-abc' }, 'development'),
    ).toThrow(/Invalid analytics environment variables/);

    errorSpy.mockRestore();
  });
});
