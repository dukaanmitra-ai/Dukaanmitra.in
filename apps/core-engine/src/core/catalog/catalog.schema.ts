import { z } from 'zod';

export const PlanIdSchema = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9-]+$/, 'planId must be a lowercase alphanumeric slug');

export const PlanDefinitionSchema = z
  .object({
    id: PlanIdSchema,
    name: z.string().min(1).max(80),
    priceInr: z.number().int().min(0),
    currency: z.literal('INR').default('INR'),
    billingCycle: z.enum(['forever', 'month', 'year']),
    priceLabel: z.string().min(1).max(40),
    shortLabel: z.string().min(1).max(24),
    trialDays: z.number().int().min(0).max(90).default(0),
    isFree: z.boolean(),
    isPopular: z.boolean().default(false),
    badge: z.string().max(32).nullable().default(null),
    description: z.string().min(1).max(240),
    features: z.array(z.string().min(1).max(120)).min(1),
    ctaLabel: z.string().min(1).max(40),
    active: z.boolean().default(true),
  })
  .superRefine((plan, ctx) => {
    if (plan.isFree && plan.priceInr !== 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['priceInr'],
        message: 'Free plans must have priceInr equal to 0',
      });
    }
    if (!plan.isFree && plan.priceInr <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['priceInr'],
        message: 'Paid plans must have a positive INR price',
      });
    }
  });

export const TrialPolicySchema = z.object({
  trialDays: z.number().int().min(0).max(90),
  summaryEn: z.string().min(1).max(400),
  summaryHinglish: z.string().min(1).max(400),
});

export const PlansCatalogDataSchema = z
  .object({
    currency: z.literal('INR').default('INR'),
    trialPolicy: TrialPolicySchema,
    plans: z.array(PlanDefinitionSchema).min(1),
  })
  .superRefine((data, ctx) => {
    const ids = new Set<string>();
    for (const plan of data.plans) {
      if (ids.has(plan.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['plans'],
          message: `Duplicate plan id: ${plan.id}`,
        });
      }
      ids.add(plan.id);
    }
  });

export const BrandMetadataSchema = z.object({
  monogram: z.string().min(1).max(4),
  wordmark: z.string().min(1).max(60),
  domain: z.string().min(1).max(100),
  taglineEn: z.string().min(1).max(160),
  taglineHinglish: z.string().min(1).max(160),
  announcementEn: z.string().min(1).max(120),
  announcementHinglish: z.string().min(1).max(120),
  footerCopyright: z.string().min(1).max(200),
  supportNote: z.string().min(1).max(200),
});

export const LocaleCopyBundleSchema = z.object({
  login: z.object({
    title: z.string().min(1),
    subtitle: z.string().min(1),
    liveInrBadge: z.string().min(1),
    demoTitle: z.string().min(1),
    demoDescription: z.string().min(1),
    demoCta: z.string().min(1),
    accountLoginTitle: z.string().min(1),
    mobileEmailLabel: z.string().min(1),
    mobileEmailPlaceholder: z.string().min(1),
    pinPasswordLabel: z.string().min(1),
    signInCta: z.string().min(1),
    googleCta: z.string().min(1),
    currentPlansHeading: z.string().min(1),
    viewFullPlansCta: z.string().min(1),
  }),
  pricing: z.object({
    heading: z.string().min(1),
    subheading: z.string().min(1),
    footnote: z.string().min(1),
    freeCta: z.string().min(1),
  }),
  dashboard: z.object({
    loadingMessage: z.string().min(1),
    customerNotePrefix: z.string().min(1),
    autoReplyBadge: z.string().min(1),
    shelfScannerTitle: z.string().min(1),
    shelfScannerDescription: z.string().min(1),
    shelfScannerEmptyTitle: z.string().min(1),
    shelfScannerEmptySubtitle: z.string().min(1),
    alertModalTitle: z.string().min(1),
    alertModalActionPrefix: z.string().min(1),
    alertModalBadge: z.string().min(1),
  }),
  whatsapp: z.object({
    demoBadge: z.string().min(1),
    heading: z.string().min(1),
    subtitle: z.string().min(1),
    headerBadge: z.string().min(1),
    statusOnline: z.string().min(1),
    footerEncrypted: z.string().min(1),
    footerAssistant: z.string().min(1),
    welcomeMessage: z.string().min(1),
  }),
});

export const BrandCopyCatalogDataSchema = z.object({
  brand: BrandMetadataSchema,
  locales: z.object({
    en: LocaleCopyBundleSchema,
    hinglish: LocaleCopyBundleSchema,
  }),
});

export const UpdatePlansRequestSchema = z.object({
  data: PlansCatalogDataSchema,
  summary: z.string().min(3).max(240).default('Updated pricing catalog'),
});

export const UpdateBrandCopyRequestSchema = z.object({
  data: BrandCopyCatalogDataSchema,
  summary: z.string().min(3).max(240).default('Updated brand and copy catalog'),
});

export type PlanDefinition = z.infer<typeof PlanDefinitionSchema>;
export type PlansCatalogData = z.infer<typeof PlansCatalogDataSchema>;
export type BrandMetadata = z.infer<typeof BrandMetadataSchema>;
export type LocaleCopyBundle = z.infer<typeof LocaleCopyBundleSchema>;
export type BrandCopyCatalogData = z.infer<typeof BrandCopyCatalogDataSchema>;

export interface VersionedCatalogEnvelope<T> {
  key: 'plans' | 'brand-copy';
  version: number;
  etag: string;
  updatedAt: string;
  updatedBy: string;
  data: T;
}

export interface CatalogAuditEntry {
  id: string;
  configKey: string;
  previousVersion: number;
  newVersion: number;
  actorId: string;
  actorEmail?: string;
  actorRole: string;
  summary: string;
  diff?: Record<string, unknown>;
  createdAt: string;
}
