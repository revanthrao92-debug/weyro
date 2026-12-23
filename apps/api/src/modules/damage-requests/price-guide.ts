import {
  choosePriceGuide,
  QUOTE_WINDOW_DAYS,
  type PriceGuide,
} from '@weyro/api-contracts';
import type { PrismaService } from '../../prisma/prisma.service';

/** Quotes that never really competed (withdrawn) don't count; everything a garage actually offered does. */
const COUNTED_QUOTE_STATUSES = ['PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED'] as const;
/** Enough rows for the percentiles; a job type + size beyond this is already well covered. */
const MAX_ROWS = 2000;

/**
 * The customer's price guide for a job type + car size (docs/PRICE_SUGGESTIONS_PLAN.md): real quotes
 * on Weyro first, else an estimate from partner garages' own price lists, else null. Demo accounts
 * (User.isDemo) never count, on either side; only verified, live garages' price lists count.
 * shortcut: computed per request view (two indexed reads); move to a nightly table if request pages
 * get slow.
 */
export async function loadPriceGuide(
  prisma: Pick<PrismaService, 'quotation' | 'garagePrice'>,
  jobType: string | null | undefined,
  carSize: string | null | undefined,
): Promise<PriceGuide | null> {
  if (!jobType || !carSize) return null;
  // The request page polls every 15 s and the guide barely changes: cache it per job + size.
  const key = `${jobType}|${carSize}`;
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.guide;
  const guide = await computePriceGuide(prisma, jobType, carSize);
  cache.set(key, { guide, until: Date.now() + CACHE_MS });
  if (cache.size > 1_000) cache.clear();
  return guide;
}

/** Per-process cache (5 min). shortcut: a new price or quote shows within 5 minutes, not at once. */
const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { guide: PriceGuide | null; until: number }>();
export function clearPriceGuideCache(): void {
  cache.clear();
}

async function computePriceGuide(
  prisma: Pick<PrismaService, 'quotation' | 'garagePrice'>,
  jobType: string,
  carSize: string,
): Promise<PriceGuide | null> {
  const since = new Date(Date.now() - QUOTE_WINDOW_DAYS * 24 * 60 * 60_000);
  const [quotes, priceLists] = await Promise.all([
    prisma.quotation.findMany({
      where: {
        status: { in: [...COUNTED_QUOTE_STATUSES] },
        deletedAt: null,
        createdAt: { gte: since },
        // Same garages as the price lists: verified, live, real (not demo); live requests only.
        request: { jobType, carSize, deletedAt: null, customer: { user: { isDemo: false } } },
        provider: { verificationStatus: 'VERIFIED', deletedAt: null, user: { isDemo: false, isActive: true } },
      },
      select: { providerId: true, totalCost: true },
      orderBy: { createdAt: 'desc' },
      take: MAX_ROWS,
    }),
    prisma.garagePrice.findMany({
      where: {
        jobType,
        carSize,
        provider: { verificationStatus: 'VERIFIED', deletedAt: null, user: { isDemo: false, isActive: true } },
      },
      select: { providerId: true, lowPrice: true, highPrice: true },
    }),
  ]);
  return choosePriceGuide(
    quotes.map((q) => ({ providerId: q.providerId, total: Number(q.totalCost) })),
    priceLists.map((p) => ({ providerId: p.providerId, low: Number(p.lowPrice), high: Number(p.highPrice) })),
  );
}
