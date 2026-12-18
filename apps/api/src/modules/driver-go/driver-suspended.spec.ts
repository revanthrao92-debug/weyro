import { ForbiddenException } from '@nestjs/common';
import { DriverGoService } from './driver-go.service';

/** Lifecycle audit #2: a suspended driver sees no customer details (trip lists and trip pages). */
describe('DriverGoService while suspended', () => {
  const driver = (verificationStatus: string) => ({
    id: 'prov-d', providerType: 'DRIVER', verificationStatus, driverProfile: { availability: [] }, user: {},
  });
  const make = (status: string) => {
    const prisma: any = {
      providerProfile: { findUnique: jest.fn().mockResolvedValue(driver(status)) },
      driverBooking: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        aggregate: jest.fn().mockResolvedValue({ _sum: { driverEarning: 0 }, _count: 0 }),
      },
    };
    return { svc: new DriverGoService(prisma, {} as never), prisma };
  };
  const user = { sub: 'u-d', role: 'PROVIDER' } as never;

  it('refuses trip lists and trip pages, without reading any trip', async () => {
    const { svc, prisma } = make('SUSPENDED');
    await expect(svc.getJobs(user)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.getJob(user, 'job-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.driverBooking.findMany).not.toHaveBeenCalled();
    expect(prisma.driverBooking.findFirst).not.toHaveBeenCalled();
  });

  it('a verified driver still reads trips', async () => {
    const { svc, prisma } = make('VERIFIED');
    await svc.getJobs(user, 'ASSIGNED' as never).catch(() => undefined);
    expect(prisma.driverBooking.findMany).toHaveBeenCalled();
  });

  it('earnings still work for a suspended driver, with no customer details in the trips', async () => {
    const { svc, prisma } = make('SUSPENDED');
    prisma.driverBooking.findMany.mockResolvedValue([{
      id: 'job-1', status: 'COMPLETED', totalAmount: 900, driverEarning: 720, platformFee: 180,
      pickupAddress: 'Road 12, Banjara Hills', pickupLatitude: 17.41, destinationAddress: 'Airport',
      notes: 'Call at the gate', customer: { firstName: 'Asha', lastName: 'Reddy', user: { phone: '+919876543210' } },
      vehicle: { make: 'Honda', model: 'City', registrationNumber: 'TS09AB1234' },
    }]);
    const res: any = await svc.getEarnings(user);
    const text = JSON.stringify(res.trips);
    for (const leak of ['Banjara', 'Airport', 'gate', 'Asha', 'Reddy', 'TS09AB1234', '3210']) expect(text).not.toContain(leak);
    expect(res.trips[0]).toMatchObject({ status: 'COMPLETED', driverEarning: 720 });
  });
});
