import { Suspense } from 'react';
import PricingClient from './pricing-client';

export default function PricingPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-[60vh] flex items-center justify-center text-muted-foreground">
          Loading pricing plans...
        </div>
      }
    >
      <PricingClient />
    </Suspense>
  );
}
