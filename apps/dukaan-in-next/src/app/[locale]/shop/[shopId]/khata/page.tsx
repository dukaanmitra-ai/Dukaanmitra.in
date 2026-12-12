import { notFound } from 'next/navigation';
import KhataClient from '@/components/storefront/khata-client';
import { CORE_ENGINE_BASE_URL, getDemoStore } from '@/lib/storefront-server';
import type { PublicStoreProfile } from '@/lib/storefront-types';

export const dynamic = 'force-dynamic';

async function loadStoreProfile(shopId: string): Promise<PublicStoreProfile | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(
      `${CORE_ENGINE_BASE_URL}/api/consumer/stores/${encodeURIComponent(shopId)}/catalog`,
      { cache: 'no-store', signal: controller.signal }
    );
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (data?.store) return data.store;
    }
  } catch {
    // Fallback to local verified demo store profile
  }

  return getDemoStore(shopId)?.store ?? null;
}

export default async function ShopKhataPage({
  params: { locale, shopId },
}: {
  params: { locale: string; shopId: string };
}) {
  const store = await loadStoreProfile(shopId);
  if (!store) {
    notFound();
  }

  return <KhataClient locale={locale} store={store} />;
}
