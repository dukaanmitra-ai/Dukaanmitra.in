import { notFound } from 'next/navigation';
import StorefrontClient from '@/components/storefront/storefront-client';
import { CORE_ENGINE_BASE_URL, getDemoStore } from '@/lib/storefront-server';
import type { PublicCatalogProduct, PublicStoreProfile } from '@/lib/storefront-types';

export const dynamic = 'force-dynamic';

async function loadCatalog(shopId: string): Promise<{
  store: PublicStoreProfile;
  categories: string[];
  products: PublicCatalogProduct[];
} | null> {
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
      if (data?.store && Array.isArray(data?.products)) {
        return {
          store: data.store,
          categories: Array.isArray(data.categories) ? data.categories : [],
          products: data.products,
        };
      }
    }
  } catch {
    // Fall back to verified demo catalog when core-engine is offline
  }

  const demo = getDemoStore(shopId);
  if (!demo) return null;

  const categories = Array.from(new Set(demo.products.map((p) => p.category))).sort();
  return {
    store: demo.store,
    categories,
    products: demo.products,
  };
}

export default async function ShopStorefrontPage({
  params: { locale, shopId },
}: {
  params: { locale: string; shopId: string };
}) {
  const catalog = await loadCatalog(shopId);
  if (!catalog) {
    notFound();
  }

  return (
    <StorefrontClient
      locale={locale}
      initialStore={catalog.store}
      initialCategories={catalog.categories}
      initialProducts={catalog.products}
    />
  );
}
