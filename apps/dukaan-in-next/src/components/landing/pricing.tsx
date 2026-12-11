'use client';

import React from 'react';
import { motion } from 'framer-motion';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/routing';
import { Check } from 'lucide-react';

export function Pricing() {
  const t = useTranslations('LandingPage.pricing');

  const plans = [
    {
      key: 'basic' as const,
      features: [t('plans.basic.f1'), t('plans.basic.f2'), t('plans.basic.f3')],
      popular: false,
    },
    {
      key: 'pro' as const,
      features: [t('plans.pro.f1'), t('plans.pro.f2'), t('plans.pro.f3'), t('plans.pro.f4')],
      popular: false,
    },
    {
      key: 'growth' as const,
      features: [
        t('plans.growth.f1'),
        t('plans.growth.f2'),
        t('plans.growth.f3'),
        t('plans.growth.f4'),
      ],
      popular: true,
    },
  ];

  return (
    <section className="py-32 container px-6">
      <div className="text-center mb-24">
        <h2 className="text-4xl md:text-6xl font-black tracking-tight uppercase mb-6 text-gradient">
          {t('title')}
        </h2>
        <p className="text-primary font-bold tracking-widest uppercase text-sm">
          {t('subtitle')}
        </p>
      </div>

      <div className="grid md:grid-cols-3 gap-8">
        {plans.map((p, i) => (
          <motion.div
            key={p.key}
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ delay: i * 0.1 }}
            className={`relative p-10 rounded-[3rem] flex flex-col border transition-all duration-500 ${
              p.popular
                ? 'bg-white/5 border-primary shadow-2xl scale-105 z-10'
                : 'bg-white/[0.02] border-white/10 hover:border-white/20'
            }`}
          >
            {p.popular && (
              <div className="absolute -top-4 left-1/2 -translate-x-1/2 bg-primary text-black text-[10px] font-black uppercase px-4 py-1 rounded-full whitespace-nowrap">
                {t('popular')}
              </div>
            )}

            <div className="mb-10">
              <h3 className="text-2xl font-black tracking-tight uppercase mb-4 opacity-70">
                {t(`plans.${p.key}.name`)}
              </h3>
              <div className="flex items-baseline gap-1">
                <span className="text-5xl font-black tracking-tighter text-white">
                  {t(`plans.${p.key}.price`)}
                </span>
                <span className="text-xs font-bold text-muted-foreground uppercase">
                  {t('perMonth')}
                </span>
              </div>
            </div>

            <div className="flex-1 space-y-6 mb-12">
              {p.features.map((feat, j) => (
                <div key={j} className="flex items-center gap-4">
                  <div className="w-5 h-5 bg-primary/20 text-primary rounded-full flex items-center justify-center shrink-0">
                    <Check size={12} strokeWidth={4} />
                  </div>
                  <span className="text-sm font-medium text-white/80">{feat}</span>
                </div>
              ))}
            </div>

            <div className="mt-auto space-y-8">
              <div className="p-6 rounded-[2rem] bg-white/5 border border-white/5">
                <p className="text-[10px] font-black uppercase tracking-widest text-primary/70 mb-2">
                  {t('bestForLabel')}
                </p>
                <p className="text-xs font-medium tracking-tight leading-relaxed">
                  {t(`plans.${p.key}.bestFor`)}
                </p>
              </div>
              <Button
                variant={p.popular ? 'default' : 'outline'}
                className={`w-full h-16 rounded-2xl font-black uppercase text-lg ${
                  p.popular ? 'glow-primary' : ''
                }`}
                asChild
              >
                <Link href="/login">{t('choosePlan')}</Link>
              </Button>
            </div>
          </motion.div>
        ))}
      </div>
      <p className="text-center mt-12 text-muted-foreground font-bold opacity-60">
        {t('note')}
      </p>
    </section>
  );
}
