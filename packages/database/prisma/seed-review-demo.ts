/**
 * Demo accounts for App Store / Google Play reviewers (and for screenshots). Unlike the other seed
 * scripts this one may run against the live database, so it is fenced in:
 *   - it only creates/updates its own accounts (emails ending @weyro.in listed below) and their data;
 *   - it needs REVIEW_DEMO=true, a strong REVIEW_DEMO_PASSWORD, and phone numbers YOU own (so a
 *     demo account never takes a real person's number);
 *   - against a non-local database you must also set REVIEW_DEMO_CONFIRM_HOST to that database's host.
 * Safe to run again: it updates in place.
 *
 *   REVIEW_DEMO=true REVIEW_DEMO_PASSWORD='...' \
 *   REVIEW_CUSTOMER_PHONE=+91... REVIEW_GARAGE_PHONE=+91... REVIEW_DEALER_PHONE=+91... \
 *   [REVIEW_DEMO_CONFIRM_HOST=<db host>] npx ts-node prisma/seed-review-demo.ts
 *
 * Reviewers log in with email + password (no SMS code needed). The garage always has one CONFIRMED job
 * (a new one is made on the next run if a reviewer finished or cancelled it), so live location can be
 * shown: open the job, tap "On the way", then turn on location sharing.
 */
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { normalizePhone } from '@weyro/validation';
import { isLocalDatabaseUrl } from './local-only';

export const REVIEW_ACCOUNTS = {
  customer: 'review.customer@weyro.in',
  garage: 'review.garage@weyro.in',
  dealer: 'review.dealer@weyro.in',
} as const;

// Banjara Hills / Jubilee Hills, Hyderabad (launch city).
const GARAGE_AT = { latitude: 17.4126, longitude: 78.4392, address: 'Road 12, Banjara Hills, Hyderabad' };
const CUSTOMER_AT = { latitude: 17.4239, longitude: 78.4071, address: 'Road 36, Jubilee Hills, Hyderabad' };

function settings() {
  if (process.env.REVIEW_DEMO !== 'true') throw new Error('Set REVIEW_DEMO=true to create the reviewer demo accounts.');
  const password = process.env.REVIEW_DEMO_PASSWORD ?? '';
  if (password.length < 12 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password)) {
    throw new Error('REVIEW_DEMO_PASSWORD must be 12+ characters with upper case, lower case and a digit.');
  }
  const phone = (name: string) => {
    const value = normalizePhone(process.env[name] ?? '');
    if (!value) throw new Error(`${name} must be an Indian mobile number you own (+91...).`);
    return value;
  };
  const phones = {
    customer: phone('REVIEW_CUSTOMER_PHONE'),
    garage: phone('REVIEW_GARAGE_PHONE'),
    dealer: phone('REVIEW_DEALER_PHONE'),
  };
  if (new Set(Object.values(phones)).size !== 3) throw new Error('Use three different phone numbers.');
  const url = process.env.DATABASE_URL ?? '';
  if (!isLocalDatabaseUrl(url)) {
    const host = (() => {
      try {
        return new URL(url).hostname;
      } catch {
        return '';
      }
    })();
    if (!host || process.env.REVIEW_DEMO_CONFIRM_HOST !== host) {
      throw new Error(`Not a local database. To write the reviewer accounts to ${host || 'it'}, set REVIEW_DEMO_CONFIRM_HOST=${host}.`);
    }
  }
  return { password, phones };
}

const prisma = new PrismaClient();

async function upsertUser(email: string, phone: string, passwordHash: string, role: 'CUSTOMER' | 'PROVIDER') {
  // Never turn an existing REAL account into a demo one: its chats, quotes and orders with real
  // people would stay open across the line (audit #21 review).
  const existing = await prisma.user.findUnique({ where: { email }, select: { isDemo: true } });
  if (existing && !existing.isDemo) {
    throw new Error(`${email} already exists as a real account; use a fresh review email.`);
  }
  const existingPhone = await prisma.user.findUnique({ where: { phone }, select: { email: true } });
  if (existingPhone && existingPhone.email !== email) {
    throw new Error(`${phone} already belongs to another account; choose another number.`);
  }
  // isDemo: these accounts live in their own world and never meet real customers or businesses
  // (audit #21), which is what makes it safe to create them on production for store review.
  return prisma.user.upsert({
    where: { email },
    update: { phone, passwordHash, role, isActive: true, isDemo: true, deletedAt: null, phoneVerified: true, emailVerified: true },
    create: { email, phone, passwordHash, role, isActive: true, isDemo: true, phoneVerified: true, emailVerified: true },
  });
}

async function main() {
  const { password, phones } = settings();
  const passwordHash = await bcrypt.hash(password, 10);

  // ── Accounts ──
  const customerUser = await upsertUser(REVIEW_ACCOUNTS.customer, phones.customer, passwordHash, 'CUSTOMER');
  const garageUser = await upsertUser(REVIEW_ACCOUNTS.garage, phones.garage, passwordHash, 'PROVIDER');
  const dealerUser = await upsertUser(REVIEW_ACCOUNTS.dealer, phones.dealer, passwordHash, 'PROVIDER');

  const customer = await prisma.customerProfile.upsert({
    where: { userId: customerUser.id },
    update: { firstName: 'Asha', lastName: 'Reddy', deletedAt: null },
    create: { userId: customerUser.id, firstName: 'Asha', lastName: 'Reddy' },
  });
  const garageFields = {
    businessName: 'Banjara Motor Works',
    providerType: 'GARAGE' as const,
    description: 'Multi-brand repair, servicing and denting/painting. Demo account for app review.',
    phone: phones.garage,
    ...GARAGE_AT,
    serviceRadiusKm: 25,
    verificationStatus: 'VERIFIED' as const,
    isAvailable: true,
    deletedAt: null,
  };
  const garage = await prisma.providerProfile.upsert({
    where: { userId: garageUser.id },
    update: garageFields,
    create: { userId: garageUser.id, ...garageFields },
  });
  const dealerFields = {
    businessName: 'Hyderabad Auto Spares',
    providerType: 'PARTS_DEALER' as const,
    description: 'Genuine and OEM parts for popular Indian cars. Demo account for app review.',
    phone: phones.dealer,
    latitude: 17.4011,
    longitude: 78.4747,
    address: 'Kingkoti Road, Hyderabad',
    serviceRadiusKm: 30,
    verificationStatus: 'VERIFIED' as const,
    isAvailable: true,
    deletedAt: null,
  };
  const dealer = await prisma.providerProfile.upsert({
    where: { userId: dealerUser.id },
    update: dealerFields,
    create: { userId: dealerUser.id, ...dealerFields },
  });

  // ── Customer's car ──
  const vehicle =
    (await prisma.vehicle.findFirst({ where: { customerId: customer.id, registrationNumber: 'TS09EX4521' } })) ??
    (await prisma.vehicle.create({
      data: { customerId: customer.id, make: 'Maruti Suzuki', model: 'Baleno', year: 2021, registrationNumber: 'TS09EX4521', color: 'Grey' },
    }));

  // ── An open request with a quote waiting (reviewer can compare and accept) ──
  const inAMonth = new Date(Date.now() + 30 * 86_400_000);
  const openTitle = 'Front bumper dent and scratch';
  let openRequest = await prisma.serviceRequest.findFirst({ where: { customerId: customer.id, title: openTitle } });
  if (!openRequest || !['OPEN', 'QUOTES_RECEIVED'].includes(openRequest.status)) {
    openRequest = await prisma.serviceRequest.create({
      data: {
        customerId: customer.id,
        vehicleId: vehicle.id,
        category: 'REPAIR',
        title: openTitle,
        description: 'Small dent on the front bumper after a parking bump, paint scratched. Need it fixed this week.',
        ...CUSTOMER_AT,
        status: 'QUOTES_RECEIVED',
        expiresAt: inAMonth,
      },
    });
  }
  await prisma.quotation.upsert({
    where: { requestId_providerId: { requestId: openRequest.id, providerId: garage.id } },
    update: {},
    create: {
      requestId: openRequest.id,
      providerId: garage.id,
      partsCost: 1800,
      labourCost: 1200,
      totalCost: 3000,
      warrantyDays: 90,
      etaDescription: 'Same day if dropped by 10 am',
      notes: 'Includes dent removal, primer and colour-matched paint.',
    } as never,
  });

  // ── A finished job with a review (shows ratings and history) ──
  const doneTitle = 'Periodic service, 30,000 km';
  let doneRequest = await prisma.serviceRequest.findFirst({ where: { customerId: customer.id, title: doneTitle } });
  if (!doneRequest) {
    doneRequest = await prisma.serviceRequest.create({
      data: {
        customerId: customer.id,
        vehicleId: vehicle.id,
        category: 'MAINTENANCE',
        title: doneTitle,
        description: 'Oil and filter change, brake check, general inspection.',
        ...CUSTOMER_AT,
        status: 'COMPLETED',
        expiresAt: inAMonth,
      },
    });
    const quote = await prisma.quotation.create({
      data: {
        requestId: doneRequest.id,
        providerId: garage.id,
        partsCost: 2600,
        labourCost: 900,
        totalCost: 3500,
        warrantyDays: 30,
        etaDescription: 'Ready by evening',
        status: 'ACCEPTED',
      } as never,
    });
    const booking = await prisma.booking.create({
      data: {
        quotationId: quote.id,
        requestId: doneRequest.id,
        customerId: customer.id,
        providerId: garage.id,
        status: 'COMPLETED',
        completedAt: new Date(Date.now() - 5 * 86_400_000),
      } as never,
    });
    await prisma.review.create({
      data: { bookingId: booking.id, customerId: customer.id, providerId: garage.id, rating: 5, comment: 'Quick, clear pricing, car came back spotless.' },
    });
  }
  const active = await prisma.review.findMany({ where: { providerId: garage.id, status: 'ACTIVE' }, select: { rating: true } });
  await prisma.providerProfile.update({
    where: { id: garage.id },
    data: {
      totalReviews: active.length,
      avgRating: active.length ? Number((active.reduce((a, r) => a + r.rating, 0) / active.length).toFixed(1)) : 0,
      completedJobs: await prisma.booking.count({ where: { providerId: garage.id, status: 'COMPLETED' } }),
    },
  });

  // ── A confirmed job for the garage (reviewers: "On the way", then live location; no payment needed yet) ──
  const liveTitle = 'Car not starting, check battery at home';
  let liveRequest = await prisma.serviceRequest.findFirst({ where: { customerId: customer.id, title: liveTitle } });
  const liveBooking = liveRequest ? await prisma.booking.findFirst({ where: { requestId: liveRequest.id } }) : null;
  if (!liveRequest || !liveBooking || ['COMPLETED', 'CANCELLED'].includes(liveBooking.status)) {
    // A fresh one each time the previous demo job was finished or cancelled by a reviewer.
    liveRequest = await prisma.serviceRequest.create({
      data: {
        customerId: customer.id,
        vehicleId: vehicle.id,
        category: 'REPAIR',
        title: liveTitle,
        description: 'Engine cranks slowly and will not start. Car is parked at home.',
        ...CUSTOMER_AT,
        status: 'ACCEPTED',
        expiresAt: inAMonth,
      },
    });
    const quote = await prisma.quotation.create({
      data: {
        requestId: liveRequest.id,
        providerId: garage.id,
        partsCost: 0,
        labourCost: 499,
        totalCost: 499,
        warrantyDays: 7,
        etaDescription: 'Within 45 minutes',
        status: 'ACCEPTED',
      } as never,
    });
    await prisma.booking.create({
      data: { quotationId: quote.id, requestId: liveRequest.id, customerId: customer.id, providerId: garage.id, status: 'CONFIRMED' } as never,
    });
  }

  // ── A chat (shows messages, Report and Block) ──
  let thread = await prisma.thread.findFirst({ where: { customerId: customer.id, providerId: garage.id, requestId: openRequest.id } });
  if (!thread) {
    // Question first, answer a few minutes later (same timestamps made the order random).
    const asked = new Date(Date.now() - 2 * 3_600_000);
    const answered = new Date(asked.getTime() + 6 * 60_000);
    thread = await prisma.thread.create({
      data: { customerId: customer.id, providerId: garage.id, requestId: openRequest.id, lastMessageAt: answered },
    });
    await prisma.message.createMany({
      data: [
        { threadId: thread.id, senderId: customerUser.id, senderRole: 'CUSTOMER', content: 'Hi, can you match the paint exactly? It is a grey Baleno.', createdAt: asked },
        { threadId: thread.id, senderId: garageUser.id, senderRole: 'PROVIDER', content: 'Yes, we mix the paint by your car\'s colour code. It will match.', createdAt: answered },
      ],
    });
  }

  // ── Dealer's shop ──
  // Realistic part numbers (store screenshots come from this data). `was` renames the first version's codes.
  const parts = [
    { name: 'Front brake pads (set)', partNumber: '55810M68P00', was: 'REVIEW-BP-BALENO', price: 1450, compatibleMakes: ['Maruti Suzuki'], compatibleModels: ['Baleno', 'Swift'] },
    { name: 'Engine oil filter', partNumber: '16510M68K00', was: 'REVIEW-OF-K12', price: 290, compatibleMakes: ['Maruti Suzuki'], compatibleModels: ['Baleno', 'Dzire', 'Swift'] },
    { name: 'Cabin air filter', partNumber: '97133C8000', was: 'REVIEW-CAF-I20', price: 520, compatibleMakes: ['Hyundai'], compatibleModels: ['i20', 'Venue'] },
  ];
  for (const { was, ...part } of parts) {
    await prisma.sparePart.updateMany({ where: { providerId: dealer.id, partNumber: was }, data: { partNumber: part.partNumber } });
    const existing = await prisma.sparePart.findFirst({ where: { providerId: dealer.id, partNumber: part.partNumber } });
    if (!existing) {
      await prisma.sparePart.create({
        data: { providerId: dealer.id, ...part, condition: 'OEM', stockQuantity: 10, description: 'Demo listing for app review.' } as never,
      });
    }
  }

  console.log('Reviewer demo accounts are ready (password: the REVIEW_DEMO_PASSWORD you set):');
  for (const [kind, email] of Object.entries(REVIEW_ACCOUNTS)) console.log(`  ${kind.padEnd(8)} ${email}`);
}

main()
  .catch((error) => {
    console.error(error.message ?? error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
