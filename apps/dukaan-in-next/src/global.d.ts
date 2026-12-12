import type common from '../messages/en/common.json';
import type landing from '../messages/en/landing.json';
import type auth from '../messages/en/auth.json';
import type dashboard from '../messages/en/dashboard.json';
import { routing } from './i18n/routing';

type AppMessages = typeof common & typeof landing & typeof auth & typeof dashboard;

declare global {
  interface IntlMessages extends AppMessages {}
}

declare module 'next-intl' {
  interface AppConfig {
    Locale: (typeof routing.locales)[number];
    Messages: AppMessages;
  }
}
