import { getRequestConfig } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { routing } from './routing';

const NAMESPACES = ['common', 'landing', 'auth', 'dashboard'] as const;

type AppLocale = (typeof routing.locales)[number];

export async function loadLocaleMessages(locale: AppLocale) {
  const modules = await Promise.all(
    NAMESPACES.map((ns) => import(`../../messages/${locale}/${ns}.json`).then((m) => m.default))
  );
  return Object.assign({}, ...modules);
}

export default getRequestConfig(async ({ locale, requestLocale }) => {
  const requested = locale ?? (await requestLocale);

  if (requested && !routing.locales.includes(requested as AppLocale)) {
    notFound();
  }

  const resolvedLocale = (requested as AppLocale) || routing.defaultLocale;

  return {
    locale: resolvedLocale,
    messages: await loadLocaleMessages(resolvedLocale),
  };
});
