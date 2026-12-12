
import { Check, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { Link } from '@/i18n/routing';

const plans = [
  {
    id: 'free',
    title: 'Khata Basic',
    price: '₹0',
    period: '/ forever',
    description: 'New shops adopting digital Khata and WhatsApp reports.',
    features: ['100 transactions/mo', 'Basic udhaar tracking', 'WhatsApp reports', 'Digital Munim AI', 'Hinglish Support'],
    isRecommended: false,
    cta: 'Start Free',
  },
  {
    id: 'merchant_pro',
    title: 'Merchant Pro',
    price: '₹299',
    period: '/ month',
    description: 'Growing shops aiming for more footfall and faster billing.',
    features: ['Unlimited transactions', 'Inventory alerts', 'Google Business Setup', 'GST-Ready Billing', 'Priority Support'],
    isRecommended: true,
    cta: 'Choose Merchant Pro',
  },
  {
    id: 'growth',
    title: 'Growth + Supply',
    price: '₹899',
    period: '/ month',
    description: 'Established stores optimizing procurement and analytics.',
    features: ['Everything in Merchant Pro', 'Advanced FMCG analytics', 'B2B Supply chain leads', 'Google Cloud Backup', 'Distributor Referrals'],
    isRecommended: false,
    cta: 'Choose Growth + Supply',
  }
];

export default function PricingPage() {
  return (
    <div className="bg-background">
      <div className="container py-24 sm:py-32">
        <div className="text-center max-w-3xl mx-auto mb-16 space-y-4">
          <div className="inline-flex items-center gap-2 bg-primary/10 px-4 py-2 rounded-full text-primary text-xs font-bold uppercase tracking-widest border border-primary/20 mb-4">
            < Zap size={14} /> Bharat-First Pricing
          </div>
          <h1 className="font-headline text-5xl md:text-7xl font-black uppercase tracking-tighter">
            Digital Munim, <br/> <span className="text-primary text-outline">Pocket-Friendly Price.</span>
          </h1>
          <p className="text-lg text-muted-foreground italic font-medium">"Bas bill bhejo, baaki system yaad rakhega."</p>
        </div>
        
        <div className="grid grid-cols-1 gap-8 md:grid-cols-3 max-w-5xl mx-auto items-stretch">
          {plans.map((plan) => (
            <Card
              key={plan.title}
              className={cn(
                'flex flex-col rounded-[2.5rem] bg-card border-4 border-border transition-all duration-300 hover:scale-[1.02]', 
                plan.isRecommended && 'border-primary shadow-heavy'
              )}
            >
              <CardHeader className="items-center text-center pb-8">
                  {plan.isRecommended && <span className="bg-primary text-primary-foreground text-[10px] font-black px-3 py-1 rounded-full uppercase tracking-widest mb-4">Most Popular</span>}
                  <CardTitle className="font-headline text-3xl font-black uppercase tracking-tight">{plan.title}</CardTitle>
                  <div className="flex items-baseline mt-4">
                  <span className="font-headline text-6xl font-black tracking-tighter">{plan.price}</span>
                  {plan.period && <span className="text-muted-foreground font-semibold ml-1">{plan.period}</span>}
                  </div>
                  <CardDescription className="pt-2 text-xs font-bold uppercase tracking-widest text-muted-foreground">{plan.description}</CardDescription>
              </CardHeader>
              <CardContent className="flex-1 px-8">
                  <ul className="space-y-4">
                  {plan.features.map((feature) => (
                      <li key={feature} className="flex items-start">
                      <Check className="w-5 h-5 text-primary mr-3 mt-0.5 shrink-0" />
                      <span className="text-sm font-bold text-muted-foreground">{feature}</span>
                      </li>
                  ))}
                  </ul>
              </CardContent>
              <CardFooter className="p-8">
                  <Button asChild className={cn('w-full rounded-2xl h-16 font-black text-xl uppercase tracking-tighter shadow-lg')} variant={plan.isRecommended ? "default" : "secondary"}>
                  <Link href={`/login?plan=${plan.id}`}>{plan.cta}</Link>
                  </Button>
              </CardFooter>
            </Card>
          ))}
        </div>

        <div className="mt-24 text-center">
            <p className="text-muted-foreground font-black uppercase tracking-[0.2em] text-[10px] mb-6 opacity-50">Trusted by the best stores</p>
            <div className="flex flex-wrap justify-center gap-12 opacity-30 grayscale contrast-200">
                <span className="font-black text-2xl tracking-tighter">SHARMA STORE</span>
                <span className="font-black text-2xl tracking-tighter">APNA CAFE</span>
                <span className="font-black text-2xl tracking-tighter">NEW MEDICO</span>
                <span className="font-black text-2xl tracking-tighter">ROYAL SALON</span>
            </div>
        </div>
      </div>
    </div>
  );
}
