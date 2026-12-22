import { GaragePriceInput, GaragePriceSchema } from '@weyro/validation';

/** A partner garage's usual price for one job and car size (price guide, admin-entered). */
export class GaragePriceDto implements GaragePriceInput {
  static readonly schema = GaragePriceSchema;

  jobType!: GaragePriceInput['jobType'];
  carSize!: GaragePriceInput['carSize'];
  lowPrice!: number;
  highPrice!: number;
}
