'use client';

import React from 'react';
import { motion } from 'framer-motion';
import { useTranslations } from 'next-intl';
import { MessageCircle, Bot, LayoutGrid, FileText } from 'lucide-react';

export function MunimFlow() {
  const t = useTranslations('LandingPage.munimFlow');

  const steps = [
    { key: 'ingress' as const, icon: <MessageCircle className="w-8 h-8" />, color: 'bg-indigo-600' },
    { key: 'reasoning' as const, icon: <Bot className="w-8 h-8" />, color: 'bg-emerald-600' },
    { key: 'ledger' as const, icon: <LayoutGrid className="w-8 h-8" />, color: 'bg-blue-600' },
    { key: 'statement' as const, icon: <FileText className="w-8 h-8" />, color: 'bg-amber-600' },
  ];

  return (
    <section className="py-32 bg-[#050505] relative overflow-hidden">
      <div className="container px-6 relative z-10">
        <div className="text-center mb-24">
          <h2 className="text-4xl md:text-6xl font-black tracking-tight uppercase mb-6 text-gradient">
            {t('title')}
          </h2>
          <p className="text-primary font-bold tracking-widest uppercase text-sm">
            {t('subtitle')}
          </p>
        </div>

        <div className="grid lg:grid-cols-4 gap-12 relative">
          {/* Connecting Line */}
          <div className="hidden lg:block absolute top-12 left-0 right-0 h-px bg-white/10 -z-0" />

          {steps.map((step, i) => (
            <motion.div
              key={step.key}
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ delay: i * 0.1 }}
              className="relative z-10 flex flex-col items-center text-center space-y-8"
            >
              <div
                className={`w-24 h-24 rounded-[2.5rem] ${step.color} shadow-2xl flex items-center justify-center text-white transform hover:scale-110 hover:rotate-6 transition-all duration-500`}
              >
                {step.icon}
              </div>

              <div className="space-y-4">
                <h3 className="text-2xl md:text-3xl font-black tracking-tight uppercase">
                  {t(`steps.${step.key}.title`)}
                </h3>
                <p className="text-muted-foreground text-sm font-medium">
                  &ldquo;{t(`steps.${step.key}.desc`)}&rdquo;
                </p>
                <div className="pt-4 space-y-2">
                  <p className="text-primary text-xs font-bold tracking-wide">
                    {t(`steps.${step.key}.detail`)}
                  </p>
                  <span className="inline-block px-3 py-1 bg-white/5 border border-white/10 rounded-full text-[10px] font-bold uppercase tracking-wider text-white/60">
                    {t(`steps.${step.key}.tech`)}
                  </span>
                </div>
              </div>
            </motion.div>
          ))}
        </div>
      </div>
    </section>
  );
}
