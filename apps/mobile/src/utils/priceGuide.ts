import type { PriceGuide } from '@weyro/api-contracts';
import { formatRupees, plural } from './format';

/**
 * The customer's price guide in words (docs/PRICE_SUGGESTIONS_PLAN.md). Always says where the
 * numbers come from and that garages set their own prices: it is a guide, never "the price".
 */
export function priceGuideText(guide: PriceGuide): { headline: string; source: string } {
  const range = `${formatRupees(guide.low)} – ${formatRupees(guide.high)}`;
  if (guide.basis.kind === 'WEYRO_QUOTES') {
    return {
      headline: `Usually ${range}`,
      source: `What garages quoted on Weyro for this job (${plural(guide.basis.quotes, 'quote')}). Garages set their own prices.`,
    };
  }
  return {
    headline: `Estimate: ${range}`,
    source: `From the price lists of ${plural(guide.basis.garages, 'Hyderabad garage')}. Garages set their own prices.`,
  };
}
