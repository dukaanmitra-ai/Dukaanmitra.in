import { useCallback } from 'react';
import {
  trackAnalyticsEvent,
  type AnalyticsEventMap,
  type AnalyticsEventName,
} from '../lib/analytics';

export type { AnalyticsEventMap, AnalyticsEventName };

export function useAnalyticsEvent() {
  const trackEvent = useCallback(
    <E extends AnalyticsEventName>(eventName: E, eventParams?: AnalyticsEventMap[E]) => {
      trackAnalyticsEvent(eventName, eventParams);
    },
    [],
  );

  return { trackEvent };
}

