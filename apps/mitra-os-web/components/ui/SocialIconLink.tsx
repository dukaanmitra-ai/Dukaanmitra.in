import React from "react";
import { cn } from "../../lib/utils";

export type SocialIconLinkProps = {
  href: string;
  label: string;
  icon: any;
  id?: string;
  className?: string;
  style?: Record<string, unknown>;
  title?: string;
  tabIndex?: number;
  onClick?: (...args: any[]) => void;
  "data-testid"?: string;
};

type SocialIconLinkComponent = {
  (
    props: SocialIconLinkProps & { ref?: unknown; key?: string | number | null },
  ): any;
  displayName?: string;
};

export const SocialIconLink: SocialIconLinkComponent = React.forwardRef<
  HTMLAnchorElement,
  SocialIconLinkProps
>(({ href, label, icon, className, ...props }, ref) => {
  const trimmedLabel = label.trim();
  if (!trimmedLabel) {
    throw new Error("SocialIconLink requires a non-empty label prop.");
  }

  const decorativeIcon = React.cloneElement(icon, {
    "aria-hidden": true,
    focusable: "false",
  });

  return (
    <a
      ref={ref}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "inline-flex items-center justify-center p-2 rounded-full bg-slate-800 text-slate-300 hover:text-white transition-all hover:-translate-y-1",
        className,
      )}
      {...props}
    >
      {decorativeIcon}
      <span className="sr-only">{trimmedLabel}</span>
    </a>
  );
});

SocialIconLink.displayName = "SocialIconLink";
