import Link from 'next/link';
import { BadgeCheck, MapPin, ArrowRight, Store, Wallet } from 'lucide-react';
import { listFeaturedStores } from '@/lib/storefront-server';

export const dynamic = 'force-dynamic';

export default function ShopDirectoryPage({
  params: { locale },
}: {
  params: { locale: string };
}) {
  const stores = listFeaturedStores();
  const isHindi = locale === 'hi';

  return (
    <div className="min-h-screen flex flex-col bg-[#fbf9f6] text-[#1b1c1a] antialiased">
      <header className="w-full border-b border-[#c4c7c7] bg-white sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-4">
          <Link
            href={`/${locale}/shop`}
            className="text-2xl font-semibold tracking-tight text-[#1b1c1a]"
            style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
          >
            DukaanMitra
          </Link>
          <div className="flex items-center gap-2">
            <Link
              href={`/${locale === 'hi' ? 'en' : 'hi'}/shop`}
              className="inline-flex items-center px-3 py-1.5 bg-[#f5f3f0] border border-[#c4c7c7] rounded-lg text-sm font-semibold text-[#1b1c1a] hover:border-[#747878] transition-colors"
            >
              EN / हिं
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-10">
        <div className="max-w-2xl mb-8">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#ffdea6] text-[#5d4200] border border-[#f7bd48] text-xs font-semibold mb-3">
            <BadgeCheck className="w-3.5 h-3.5" />
            <span>{isHindi ? 'सत्यापित पड़ोस की किराना दुकानें' : 'Verified Neighborhood Kirana Stores'}</span>
          </div>
          <h1
            className="text-3xl sm:text-4xl font-semibold text-[#1b1c1a] tracking-tight mb-2"
            style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
          >
            {isHindi ? 'अपनी पसंदीदा दुकान से ऑर्डर करें' : 'Order fresh groceries from your local store'}
          </h1>
          <p className="text-sm text-[#444748]">
            {isHindi
              ? 'लाइव स्टॉक देखें, UPI या उधार खाते से भुगतान करें।'
              : 'Browse live inventory, pay via UPI or add to your personal Udhaar Khata.'}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {stores.map((store) => (
            <div
              key={store.id}
              className="bg-white border border-[#c4c7c7] hover:border-[#747878] rounded-xl p-6 flex flex-col justify-between gap-5 transition-colors"
            >
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <div className="w-9 h-9 rounded-lg bg-[#f5f3f0] border border-[#c4c7c7] flex items-center justify-center">
                      <Store className="w-4 h-4 text-[#1b1c1a]" />
                    </div>
                    <h2 className="text-lg font-semibold text-[#1b1c1a]">{store.name}</h2>
                  </div>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#ffdea6] text-[#5d4200] border border-[#f7bd48] text-[11px] font-semibold">
                    <BadgeCheck className="w-3.5 h-3.5" />
                    Verified Merchant
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-[#444748]">
                  <MapPin className="w-3.5 h-3.5 shrink-0" />
                  <span>{store.address}</span>
                </div>
              </div>

              <div className="flex items-center gap-2.5 pt-2 border-t border-[#e4e2df]">
                <Link
                  href={`/${locale}/shop/${store.id}`}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#069669] text-white text-sm font-semibold hover:opacity-95 transition-opacity"
                >
                  <span>{isHindi ? 'दुकान खोलें' : 'Browse Store'}</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
                <Link
                  href={`/${locale}/shop/${store.id}/khata`}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-white border border-[#c4c7c7] text-[#1b1c1a] text-sm font-semibold hover:border-[#747878] transition-colors"
                >
                  <Wallet className="w-4 h-4" />
                  <span>{isHindi ? 'मेरा खाता' : 'My Khata'}</span>
                </Link>
              </div>
            </div>
          ))}
        </div>
      </main>

      <footer className="w-full border-t border-[#c4c7c7] bg-[#f5f3f0] mt-auto">
        <div className="max-w-7xl mx-auto px-6 py-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <span
              className="text-lg font-medium text-[#1b1c1a]"
              style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
            >
              DukaanMitra
            </span>
            <span className="text-xs text-[#444748]">© 2026 DukaanMitra. All rights reserved.</span>
          </div>
          <Link href={`/${locale}`} className="text-xs text-[#444748] hover:text-[#1b1c1a]">
            Merchant Platform
          </Link>
        </div>
      </footer>
    </div>
  );
}
