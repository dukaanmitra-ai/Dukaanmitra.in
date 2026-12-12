'use client';

import React from 'react';
import { motion } from 'framer-motion';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/routing';
import { HelpCircle, ArrowRight } from 'lucide-react';

export function ProblemSolver() {
  const t = useTranslations('LandingPage.problemSolver');

  const problems = [
    { key: 'udhaar' as const, icon: '01' },
    { key: 'sales' as const, icon: '02' },
    { key: 'orders' as const, icon: '03' },
  ];

  return (
    <section className="py-32 container px-6 relative">
      <div className="flex flex-col items-center text-center mb-24">
        <div className="inline-flex items-center gap-2 px-3 py-1 bg-secondary/10 border-l-2 border-secondary mb-6">
          <HelpCircle size={14} className="text-secondary shrink-0" />
          <span className="text-xs font-mono-ledger font-bold uppercase tracking-[0.25em] text-foreground/70">
            {t('eyebrow')}
          </span>
        </div>
        <h2 className="text-4xl md:text-7xl font-display font-medium tracking-tight leading-[1.1] mb-8 text-foreground max-w-4xl">
          {t.rich('title', {
            span: (chunks) => <span className="text-secondary">{chunks}</span>,
          })}
        </h2>
      </div>

      <div className="grid md:grid-cols-3 gap-0 border border-zinc-200 dark:border-zinc-800">
        {problems.map((p, i) => (
          <motion.div
            key={p.key}
            initial={{ opacity: 0 }}
            whileInView={{ opacity: 1 }}
            viewport={{ once: true }}
            transition={{ delay: i * 0.1 }}
            className="p-12 flex flex-col items-start text-left space-y-8 bg-white dark:bg-zinc-950 border-r last:border-r-0 border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-900 transition-all duration-500 group relative"
          >
            <div className="font-mono-ledger text-[10px] font-bold text-muted-foreground/40 group-hover:text-secondary transition-colors">
              [{p.icon}]
            </div>
            <h3 className="text-2xl md:text-3xl font-display font-medium leading-snug group-hover:translate-x-2 transition-transform text-foreground">
              {t(`items.${p.key}.problem`)}
            </h3>
            <Button
              variant="link"
              className="px-0 text-secondary font-mono-ledger font-bold uppercase tracking-widest text-xs group-hover:gap-4 transition-all"
              asChild
            >
              <Link href="/login" className="flex items-center gap-2">
                {t(`items.${p.key}.cta`)} <ArrowRight size={14} />
              </Link>
            </Button>

            {/* Corner Detail */}
            <div className="absolute bottom-4 right-4 w-2 h-2 border-r border-b border-zinc-200 dark:border-zinc-800 opacity-0 group-hover:opacity-100 transition-opacity" />
          </motion.div>
        ))}
      </div>
    </section>
  );
}
