'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { Background } from '@/components/landing/background';
import { LandingHero } from '@/components/landing/hero';
import { BentoFeatures } from '@/components/landing/bento-features';
import { LandingCTA } from '@/components/landing/cta';
import { ProblemSolver } from '@/components/landing/problem-solver';
import { MunimFlow } from '@/components/landing/munim-flow';
import { Pricing } from '@/components/landing/pricing';
import { Trust } from '@/components/landing/trust';
import { Founder, SEOContent } from '@/components/landing/seo-sections';
import { motion, useScroll, useSpring } from 'framer-motion';

const STAT_KEYS = ['activeShops', 'ledgerVolume', 'languages', 'precision'] as const;

export default function LandingPage() {
  const t = useTranslations('LandingPage.stats');
  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, {
    stiffness: 100,
    damping: 30,
    restDelta: 0.001,
  });

  return (
    <main className="relative min-h-screen text-white selection:bg-primary/30 selection:text-primary overflow-x-hidden">
      {/* Scroll Progress Bar */}
      <motion.div
        className="fixed top-0 left-0 right-0 h-1 bg-primary z-50 origin-left"
        style={{ scaleX }}
      />

      {/* Global Background */}
      <Background />

      {/* Content Sections */}
      <div className="relative z-10">
        <LandingHero />

        <div className="space-y-32 pb-32">
          <BentoFeatures />

          <ProblemSolver />

          <MunimFlow />

          {/* Stats Section */}
          <div className="container px-6">
            <div className="ledger-card p-12 md:p-20 flex flex-wrap justify-between gap-12 items-center bg-zinc-50 dark:bg-zinc-950">
              {STAT_KEYS.map((key) => (
                <div key={key} className="flex flex-col">
                  <span className="text-4xl md:text-7xl font-display font-medium tracking-tighter text-secondary">
                    {t(`${key}.val`)}
                  </span>
                  <span className="text-xs font-mono-ledger font-bold uppercase tracking-widest mt-4 text-foreground/80">
                    {t(`${key}.label`)}
                  </span>
                  <span className="text-xs font-mono-ledger text-muted-foreground mt-1 opacity-75">
                    {t(`${key}.sub`)}
                  </span>
                </div>
              ))}

              {/* Background Detail */}
              <div className="absolute inset-0 grid-pattern opacity-[0.05] pointer-events-none" />
            </div>
          </div>

          <Pricing />

          <Trust />

          <Founder />

          <SEOContent />

          <LandingCTA />
        </div>
      </div>
    </main>
  );
}
