import React from "react";
import { cn } from "../../lib/utils";

interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "default" | "flat" | "outline" | "glass";
  ref?: React.Ref<HTMLDivElement>;
}

function CardBase({
  className,
  variant = "default",
  children,
  ref,
  ...props
}: CardProps) {
  const variants = {
    default:
      "bg-white shadow-sm border border-slate-100 hover:shadow-2xl transition-all hover:scale-[1.01]",
    flat: "bg-slate-50 border-2 border-slate-100",
    outline: "bg-transparent border-[3px] border-slate-100",
    glass: "bg-white/10 backdrop-blur-xl border border-white/10",
  };

  return (
    <div
      ref={ref}
      className={cn(
        "p-6 md:p-10 rounded-[2rem] md:rounded-[3rem]",
        variants[variant],
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

CardBase.displayName = "Card";

function CardHeader({
  className,
  ref,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  ref?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={ref}
      className={cn("flex flex-col space-y-2 mb-8", className)}
      {...props}
    />
  );
}

interface CardTitleProps extends React.HTMLAttributes<HTMLHeadingElement> {
  as?: "h2" | "h3" | "h4";
  ref?: React.Ref<HTMLHeadingElement>;
}

function CardTitle({
  className,
  as: Component = "h3",
  ref,
  ...props
}: CardTitleProps) {
  return (
    <Component
      ref={ref}
      className={cn(
        "text-2xl md:text-3xl font-black text-slate-900 italic tracking-tighter uppercase leading-tight",
        className,
      )}
      {...props}
    />
  );
}

function CardDescription({
  className,
  ref,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement> & {
  ref?: React.Ref<HTMLParagraphElement>;
}) {
  return (
    <p
      ref={ref}
      className={cn(
        "text-slate-500 text-sm font-bold leading-relaxed italic opacity-80 uppercase tracking-tight",
        className,
      )}
      {...props}
    />
  );
}

function CardContent({
  className,
  ref,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  ref?: React.Ref<HTMLDivElement>;
}) {
  return <div ref={ref} className={cn("space-y-6", className)} {...props} />;
}

function CardFooter({
  className,
  ref,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  ref?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={ref}
      className={cn(
        "mt-6 md:mt-10 pt-6 md:pt-8 border-t border-slate-100",
        className,
      )}
      {...props}
    />
  );
}

export const Card = Object.assign(CardBase, {
  Header: CardHeader,
  Title: CardTitle,
  Description: CardDescription,
  Content: CardContent,
  Footer: CardFooter,
});
