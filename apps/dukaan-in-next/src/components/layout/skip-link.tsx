'use client';

import React from 'react';
import { cn } from '@/lib/utils';

interface SkipLinkProps {
  href?: string;
  label: string;
  className?: string;
}

export function SkipLink({
  href = '#main-content',
  label,
  className,
}: SkipLinkProps) {
  const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    const targetId = href.startsWith('#') ? href.slice(1) : href;
    const target = document.getElementById(targetId);
    if (target) {
      event.preventDefault();
      target.focus();
      target.scrollIntoView({ behavior: 'auto', block: 'start' });
    }
  };

  return (
    <a
      href={href}
      onClick={handleClick}
      className={cn(
        'sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[100]',
        'focus:inline-flex focus:items-center focus:px-4 focus:py-2 focus:rounded-lg',
        'focus:bg-primary focus:text-primary-foreground focus:text-sm focus:font-bold focus:shadow-lg',
        'focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:ring-offset-background',
        className
      )}
    >
      {label}
    </a>
  );
}

export default SkipLink;
