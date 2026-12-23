/**
 * The bookings list loads only the fields the serializer sends (PUBLIC_LIST_INCLUDE). Snapshot
 * guard: for a customer and for a provider, the response must equal what the old full-row load
 * produced, byte for byte. Real database.
 * Excluded from `npm test`; run via `npm run test:e2e -w @weyro/api`.
 */
import { PrismaService } from '../prisma/prisma.service';
import { BookingsService } from '../modules/quotations/bookings.service';
import { serializeBooking } from '../modules/quotations/booking-serializer';

describe('Bookings list: trimmed load, same response (real database)', () => {
  const suffix = `${Date.now()}`.slice(-7);
  let prisma: PrismaService;
  const ids: { users: string[]; customer?: string; provider?: string } = { users: [] };

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const c = await prisma.user.create({
      data: {
        email: `e2e-bshape-c-${suffix}@example.com`,
        phone: `+9177${suffix.padStart(8, '0')}`,
        passwordHash: 'x',
        role: 'CUSTOMER',
        customerProfile: { create: { firstName: 'Shape', lastName: 'Customer', avatarUrl: 'avatars/u/a.jpg' } },
      },
      include: { customerProfile: true },
    });
    const p = await prisma.user.create({
      data: {
        email: `e2e-bshape-p-${suffix}@example.com`,
        phone: `+9178${suffix.padStart(8, '0')}`,
        passwordHash: 'x',
        role: 'PROVIDER',
        providerProfile: {
          create: {
            businessName: 'Shape Garage',
            providerType: 'GARAGE',
            description: 'Body work',
            phone: `+9178${suffix.padStart(8, '0')}`,
            address: '12 Secret Lane, Pune',
            latitude: 18.52,
            longitude: 73.85,
            verificationStatus: 'VERIFIED',
          },
        },
      },
      include: { providerProfile: true },
    });
    ids.users.push(c.id, p.id);
    ids.customer = c.customerProfile!.id;
    ids.provider = p.providerProfile!.id;
    const vehicle = await prisma.vehicle.create({
      data: { customerId: ids.customer, make: 'Kia', model: 'Seltos', year: 2023, registrationNumber: `SHAPE${suffix}`, color: 'Red' },
    });
    // Three jobs: with saved car + photo + payment + review, with typed car, and a bare one.
    for (let i = 0; i < 3; i++) {
      const request = await prisma.serviceRequest.create({
        data: {
          customerId: ids.customer,
          ...(i === 0 ? { vehicleId: vehicle.id } : i === 1 ? { vehicleMake: 'Tata', vehicleModel: 'Nexon', vehicleYear: 2021 } : {}),
          category: 'REPAIR',
          title: `Shape job ${i}`,
          description: 'Snapshot test job',
          address: 'Pune',
          latitude: 18.52,
          longitude: 73.85,
          status: 'ACCEPTED',
          expiresAt: new Date(Date.now() + 86_400_000),
          ...(i === 0 ? { media: { create: [{ url: 'damage-requests/u/p.jpg', fileType: 'image/jpeg' }] } } : {}),
        },
      });
      const quote = await prisma.quotation.create({
        data: { requestId: request.id, providerId: ids.provider, partsCost: 100, labourCost: 50, totalCost: 150, etaDescription: '1 day', status: 'ACCEPTED' },
      });
      const booking = await prisma.booking.create({
        data: { quotationId: quote.id, requestId: request.id, customerId: ids.customer, providerId: ids.provider, status: i === 0 ? 'COMPLETED' : 'CONFIRMED' },
      });
      if (i === 0) {
        await prisma.payment.create({ data: { bookingId: booking.id, amount: 150, status: 'CAPTURED', method: 'UPI', paidAt: new Date() } });
        await prisma.review.create({ data: { bookingId: booking.id, customerId: ids.customer, providerId: ids.provider, rating: 5, comment: 'Great' } });
      }
    }
  });

  afterAll(async () => {
    await prisma.booking.deleteMany({ where: { customerId: ids.customer } }).catch(() => undefined);
    await prisma.serviceRequest.deleteMany({ where: { customerId: ids.customer } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  /** The list exactly as it was built before the trimmed load (full rows + serializer). */
  const oldList = async (where: object, role: string) =>
    (
      await prisma.booking.findMany({
        where: { deletedAt: null, ...where },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 20,
        include: {
          customer: true,
          provider: true,
          quotation: { include: { request: { include: { vehicle: true, media: true } } } },
          payments: true,
          review: true,
        },
      })
    ).map((b) => serializeBooking(b, role));

  it('customer and provider get exactly the same JSON as before', async () => {
    const service = new BookingsService(prisma, {} as never);
    const asCustomer = await service.getBookings({ sub: ids.users[0], phone: 'x', role: 'CUSTOMER', customerProfileId: ids.customer } as never);
    const asProvider = await service.getBookings({ sub: ids.users[1], phone: 'x', role: 'PROVIDER', providerProfileId: ids.provider } as never);
    expect(asCustomer.items).toHaveLength(3);
    expect(JSON.stringify(asCustomer.items)).toBe(JSON.stringify(await oldList({ customerId: ids.customer }, 'CUSTOMER')));
    expect(JSON.stringify(asProvider.items)).toBe(JSON.stringify(await oldList({ providerId: ids.provider }, 'PROVIDER')));
    // Never the private provider fields.
    expect(JSON.stringify(asCustomer.items)).not.toContain('Secret Lane');
  });
});
