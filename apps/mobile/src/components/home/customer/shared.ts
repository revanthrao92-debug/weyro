import { StatusTone } from '@/theme';
import { FEATURES } from '@/config/features';

export function requestTone(status: string): StatusTone {
  switch (status) {
    case 'OPEN':
    case 'QUOTES_RECEIVED':
      return 'info';
    case 'ACCEPTED':
    case 'COMPLETED':
      return 'success';
    case 'CANCELLED':
    case 'EXPIRED':
      return 'danger';
    default:
      return 'neutral';
  }
}


export const HERO_IMAGE = require('../../../../assets/images/hero-primary.jpg');
/** The hero picture's own size (keeps its shape on every screen). */
export const HERO_SIZE = { width: 1672, height: 941 };

/**
 * The six Home tiles ("What do you need?"). Repair, Spare parts and Roadside are parts of the hero
 * picture; Car service and Towing are free Unsplash photos (licence allows commercial use, no credit
 * needed), subject lifted out, logos removed. Driver Go is an illustration in the highlight colour.
 */
export type HomeService = { label: string; detail: string; go: string; urgent?: boolean } & (
  | { image: number; illustration?: never }
  | { illustration: 'driver'; image?: never }
);
const ALL_SERVICES: HomeService[] = [
  {
    label: 'Repair',
    detail: 'Engine, dents',
    go: '/requests/create?category=REPAIR',
    image: require('../../../../assets/images/service-repair.webp'),
  },
  {
    label: 'Car service',
    detail: 'Oil, filters, AC',
    go: '/requests/create?category=MAINTENANCE',
    image: require('../../../../assets/images/service-car-service.webp'),
  },
  {
    label: 'Spare parts',
    detail: 'Genuine, used',
    go: '/shop',
    image: require('../../../../assets/images/service-parts.webp'),
  },
  {
    label: 'Towing',
    detail: 'Flatbed, crane',
    go: '/requests/create?category=TOWING',
    image: require('../../../../assets/images/service-towing.webp'),
  },
  {
    label: 'Roadside SOS',
    detail: 'Battery, tyre, fuel',
    go: '/sos',
    urgent: true,
    image: require('../../../../assets/images/service-roadside.webp'),
  },
  {
    label: 'Driver Go',
    detail: 'Hire a driver',
    go: '/driver-go',
    illustration: 'driver',
  },
];

/** The Home tiles to show: Driver Go only while its feature flag is on. */
export function homeServices(driverGo: boolean = FEATURES.driverGo): HomeService[] {
  return ALL_SERVICES.filter((service) => driverGo || service.go !== '/driver-go');
}
export const SERVICES = homeServices();
// Workshop band: Unsplash (photo-1615906655593-ad0386982a0f), cropped + graded
// locally; Unsplash license allows commercial use without attribution.


/** Shop navigation categories — used when the catalogue has no listings yet. */


// Photos are bundled (free Unsplash licence), so they can't go missing like remote links did.
export const PACKAGES = [
  {
    title: 'Standard service',
    detail: 'Oil, filters, 30-point check',
    category: 'MAINTENANCE',
    image: require('../../../../assets/images/pkg-standard-service.jpg'),
  },
  {
    title: 'AC service',
    detail: 'Cooling check, gas, cabin filter',
    category: 'MAINTENANCE',
    image: require('../../../../assets/images/pkg-ac-service.jpg'),
  },
  {
    title: 'Pre-purchase check',
    detail: '200-point inspection',
    category: 'INSPECTION',
    image: require('../../../../assets/images/pkg-pre-purchase-check.jpg'),
  },
];


