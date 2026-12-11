'use client';

import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { Check } from 'lucide-react';
import Link from 'next/link';
import {
  CatalogPlan,
  FALLBACK_PLANS_CATALOG,
  getCatalogApiBaseUrl,
} from '@/lib/catalog';

export function Pricing() {
  const [plans, setPlans] = useState<CatalogPlan[]>(FALLBACK_PLANS_CATALOG.plans);

  useEffect(() => {
    let active = true;
    const baseUrl = getCatalogApiBaseUrl();
    fetch(`${baseUrl}/api/catalog/plans`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (active && body?.success && Array.isArray(body?.data?.plans)) {
          setPlans(body.data.plans.filter((p: CatalogPlan) => p.active));
        }
      })
      .catch(() => {
        // Keep bundled fallback when catalog API is unreachable
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <section className="py-32 container px-6">
      <div className="text-center mb-24">
        <h2 className="text-4xl md:text-7xl font-black italic tracking-tighter uppercase mb-6 text-gradient">
          Simple Pricing
        </h2>
        <p className="text-primary font-bold tracking-widest uppercase text-sm">
          Transparent & Scalable INR Plans
        </p>
      </div>

      <div className="grid md:grid-cols-3 gap-8">
        {plans.map((p, i) => (
          <motion.div
            key={p.id}
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ delay: i * 0.1 }}
            className={`
              relative p-10 rounded-[3rem] flex flex-col border transition-all duration-500
              ${p.isPopular ? 'bg-white/5 border-primary shadow-2xl scale-105 z-10' : 'bg-white/[0.02] border-white/10 hover:border-white/20'}
            `}
          >
            {(p.badge || p.isPopular) && (
              <div className="absolute -top-4 left-1/2 -translate-x-1/2 bg-primary text-black text-[10px] font-black uppercase px-4 py-1 rounded-full">
                {p.badge || 'Most Popular'}
              </div>
            )}

            <div className="mb-10">
              <h3 className="text-2xl font-black italic tracking-tighter uppercase mb-4 opacity-50">{p.name}</h3>
              <div className="flex items-baseline gap-1">
                <span className="text-5xl font-black tracking-tighter text-white">
                  {p.isFree ? 'Free' : `₹${p.priceInr}`}
                </span>
                <span className="text-xs font-bold text-muted-foreground uppercase italic">
                  {p.isFree ? 'forever' : '/month'}
                </span>
              </div>
            </div>

            <div className="flex-1 space-y-6 mb-12">
              {p.features.map((feat, j) => (
                <div key={j} className="flex items-center gap-4">
                  <div className="w-5 h-5 bg-primary/20 text-primary rounded-full flex items-center justify-center">
                    <Check size={12} strokeWidth={4} />
                  </div>
                  <span className="text-sm font-medium text-white/80 italic">{feat}</span>
                </div>
              ))}
            </div>

            <div className="mt-auto space-y-8">
              <div className="p-6 rounded-[2rem] bg-white/5 border border-white/5 italic">
                <p className="text-[9px] font-black uppercase tracking-widest text-primary/60 mb-2">Best For</p>
                <p className="text-xs font-medium tracking-tight leading-relaxed">{p.description}</p>
              </div>
              <Button
                asChild
                variant={p.isPopular ? 'default' : 'outline'}
                className={`w-full h-16 rounded-2xl font-black uppercase text-lg italic ${p.isPopular ? 'glow-primary' : ''}`}
              >
                <Link href={`/pricing`}>{p.ctaLabel || 'CHOOSE PLAN'}</Link>
              </Button>
            </div>
          </motion.div>
        ))}
      </div>
      <p className="text-center mt-12 text-muted-foreground font-bold italic opacity-40">
        Note: All plans include free onboarding and 24/7 WhatsApp support.
      </p>
    </section>
  );
}
