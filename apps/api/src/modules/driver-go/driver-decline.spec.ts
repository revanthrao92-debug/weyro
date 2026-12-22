import { ConflictException } from '@nestjs/common';
import { DriverGoService } from './driver-go.service';

/** BUG-23: a driver can back out of an accepted trip until it starts, never after. */
describe('DriverGoService.decline (BUG-23)', () => {
  let job: { id: string; status: string; cancellationReason?: string };
  let service: DriverGoService;
  let notify: jest.SpyInstance;
  const user = { sub: 'usr-driver', role: 'PROVIDER' } as any;

  beforeEach(() => {
    job = { id: 'job-1', status: 'REQUESTED' };
    const prisma: any = {
      driverBooking: {
        findFirst: jest.fn().mockImplementation(async () => ({ status: job.status })),
        updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
          if (job.status !== where.status) return { count: 0 };
          Object.assign(job, data);
          return { count: 1 };
        }),
        findUniqueOrThrow: jest.fn().mockImplementation(async () => ({ ...job, customer: { userId: 'usr-c' } })),
      },
    };
    service = new DriverGoService(prisma, {} as any);
    jest.spyOn(service as any, 'driverFor').mockResolvedValue({ id: 'drv-1', businessName: 'Ravi' });
    notify = jest.spyOn(service as any, 'notify').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'shapeJob').mockImplementation((j: any) => j);
  });

  it('declines a new request as before', async () => {
    await service.decline(user, 'job-1', {});
    expect(job).toMatchObject({ status: 'CANCELLED', cancellationReason: 'Declined by driver' });
    expect(notify.mock.calls[0][1]).toBe('Driver unavailable');
  });

  it.each(['CONFIRMED', 'DRIVER_EN_ROUTE', 'ARRIVED'])('cancels an accepted %s trip and tells the customer', async (status) => {
    job.status = status;
    await service.decline(user, 'job-1', {});
    expect(job).toMatchObject({ status: 'CANCELLED', cancellationReason: 'Cancelled by driver' });
    expect(notify.mock.calls[0][1]).toBe('Driver cancelled');
    expect(notify.mock.calls[0][3]).toEqual({ type: 'DRIVER_JOB_CANCELLED', driverBookingId: 'job-1' }); // notify() adds audience
  });

  it('a suspended driver can still cancel (frees the customer), but cannot move the trip on', async () => {
    (service as any).driverFor.mockResolvedValue({ id: 'drv-1', businessName: 'Ravi', verificationStatus: 'SUSPENDED' });
    job.status = 'CONFIRMED';
    await expect(service.updateStatus(user, 'job-1', { status: 'DRIVER_EN_ROUTE' } as any)).rejects.toThrow('suspended');
    await expect(service.verifyStartOtp(user, 'job-1', '123456')).rejects.toThrow('suspended');
    await service.decline(user, 'job-1', {});
    expect(job.status).toBe('CANCELLED');
  });

  it.each(['IN_PROGRESS', 'COMPLETED', 'CANCELLED'])('refuses a %s trip', async (status) => {
    job.status = status;
    await expect(service.decline(user, 'job-1', {})).rejects.toBeInstanceOf(ConflictException);
    expect(job.status).toBe(status);
    expect(notify).not.toHaveBeenCalled();
  });
});
