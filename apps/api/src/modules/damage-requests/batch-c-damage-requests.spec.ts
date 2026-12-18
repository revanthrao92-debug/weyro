import { DamageRequestsService } from './damage-requests.service';

/** Audit #29: the non-geo broadcast feed must not hand providers the customer's
 *  full last name or avatar before they win the request. */
describe('DamageRequestsService pre-award customer masking (audit #29)', () => {
  let service: DamageRequestsService;
  let prisma: any;

  beforeEach(() => {
    prisma = {
      // Audit #21: every account here is a real (non-demo) one.
      user: { findUnique: jest.fn().mockResolvedValue({ isDemo: false }) },
      providerProfile: {
        findUnique: jest.fn().mockResolvedValue({
          providerType: 'GARAGE',
          latitude: null, // forces the non-geo branch
          longitude: null,
          towingVehicleTypes: [],
          maxVehicleWeightKg: null,
          user: { isDemo: false },
        }),
      },
      serviceRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'r1',
            ref: 'R-1',
            address: 'Flat 4, Road 12, Banjara Hills, Hyderabad',
            dropoffAddress: null,
            urgency: 'NORMAL',
            createdAt: new Date(),
            media: [],
            vehicle: null,
            customer: { id: 'c1', firstName: 'Rohit', lastName: 'Sharma', avatarUrl: 'avatars/pic.jpg' },
          },
        ]),
      },
    };
    service = new DamageRequestsService(prisma, {} as any);
  });

  it('masks lastName and drops the avatar in the broadcast feed', async () => {
    const feed = await service.getBroadcastFeed({ providerId: 'p1' } as any);
    const item = feed.items[0] as any;
    expect(item.customer).toEqual({ id: 'c1', firstName: 'Rohit', lastName: 'S.', avatarUrl: null });
  });
});
