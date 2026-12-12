'use client';

import React from 'react';
import { motion } from 'framer-motion';
import { useTranslations } from 'next-intl';
import { Quote } from 'lucide-react';

export function Trust() {
  const t = useTranslations('LandingPage.trust');

  const testimonials = [
    { key: 't1' as const, icon: '👨‍🌾' },
    { key: 't2' as const, icon: '🏪' },
    { key: 't3' as const, icon: '🥛' },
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
        {testimonials.map((item, i) => (
          <motion.div
            key={item.key}
            initial={{ opacity: 0, scale: 0.95 }}
            whileInView={{ opacity: 1, scale: 1 }}
            viewport={{ once: true }}
            transition={{ delay: i * 0.1 }}
            className="p-10 rounded-[3rem] bg-white/[0.02] border border-white/5 hover:border-primary/20 transition-all duration-500 relative group"
          >
            <Quote className="absolute top-8 left-8 text-primary/10 w-16 h-16 group-hover:text-primary/20 transition-colors" />

            <p className="text-xl md:text-2xl font-bold tracking-tight text-white leading-snug relative z-10 pt-12 mb-10">
              &ldquo;{t(`items.${item.key}.quote`)}&rdquo;
            </p>

            <div className="flex items-center gap-5 pt-8 border-t border-white/5">
              <div className="w-16 h-16 bg-white/5 rounded-2xl flex items-center justify-center text-4xl shadow-xl shrink-0">
                {item.icon}
              </div>
              <div>
                <p className="text-xl font-black tracking-tight text-white leading-none mb-1">
                  {t(`items.${item.key}.name`)}
                </p>
                <p className="text-xs font-bold text-primary">
                  {t(`items.${item.key}.shop`)}
                </p>
              </div>
            </div>
          </motion.div>
        ))}
      </div>
    </section>
  );
}
