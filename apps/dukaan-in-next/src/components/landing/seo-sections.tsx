'use client';

import React from 'react';
import { motion } from 'framer-motion';
import { useTranslations } from 'next-intl';

export function Founder() {
  const t = useTranslations('LandingPage.founder');

  return (
    <section className="py-32 container px-6">
      <div className="grid lg:grid-cols-2 gap-24 items-center">
        <div className="relative">
          <motion.div
            initial={{ rotate: 3 }}
            whileHover={{ rotate: 0 }}
            className="w-full aspect-video bg-white/5 rounded-[4rem] flex items-center justify-center shadow-2xl border-8 border-[#050505] overflow-hidden group relative"
          >
            <div className="text-center space-y-6 p-12">
              <div className="w-24 h-24 bg-primary rounded-full mx-auto flex items-center justify-center text-4xl shadow-xl group-hover:scale-110 transition-transform">
                ✍️
              </div>
              <h3 className="text-2xl md:text-3xl font-black text-white tracking-tight uppercase">
                {t('cardTitle')}
              </h3>
              <div className="w-20 h-1 bg-primary mx-auto" />
            </div>
          </motion.div>
          <motion.div
            initial={{ rotate: -3 }}
            className="absolute -bottom-10 -right-10 bg-primary text-black p-8 md:p-10 rounded-[3rem] shadow-2xl"
          >
            <p className="text-3xl md:text-4xl font-black tracking-tighter">{t('name')}</p>
            <p className="text-xs font-black uppercase tracking-widest opacity-70">{t('role')}</p>
          </motion.div>
        </div>

        <div className="space-y-10">
          <div className="inline-flex items-center space-x-3 bg-primary/10 text-primary px-4 py-1.5 rounded-full text-xs font-black uppercase tracking-[0.2em]">
            {t('badge')}
          </div>
          <h2 className="text-4xl md:text-6xl font-black text-white tracking-tight leading-tight uppercase">
            {t('headline')}
          </h2>
          <p className="text-xl md:text-2xl text-muted-foreground font-bold leading-relaxed">
            {t('quote')}
          </p>
          <div className="grid grid-cols-2 gap-8 border-t border-white/5 pt-10">
            <div className="space-y-2">
              <p className="text-[11px] font-black uppercase tracking-widest text-muted-foreground">
                {t('whatsappLabel')}
              </p>
              <p className="text-xl font-black text-white">+91 63937 41171</p>
            </div>
            <div className="space-y-2">
              <p className="text-[11px] font-black uppercase tracking-widest text-muted-foreground">
                {t('emailLabel')}
              </p>
              <p className="text-xl font-black text-white">amit@dukaanmitra.in</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function SEOContent() {
  const t = useTranslations('LandingPage.seo');

  return (
    <section className="py-32 bg-white/[0.01] border-y border-white/5">
      <div className="container px-6 max-w-4xl mx-auto space-y-16">
        <div className="space-y-8">
          <h2 className="text-3xl md:text-5xl font-black tracking-tight uppercase text-white leading-tight">
            {t('title')}
          </h2>
          <div className="prose prose-invert max-w-none text-muted-foreground font-medium leading-relaxed space-y-6">
            <p>{t('p1')}</p>
            <p>{t('p2')}</p>
            <h3 className="text-2xl font-black text-white uppercase mt-12">{t('subtitle')}</h3>
            <p>{t('p3')}</p>
            <p>{t('p4')}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
