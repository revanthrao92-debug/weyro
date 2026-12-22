import { DriverGoService } from './driver-go.service';

/** Every DriverGoService alert goes to the customer of the trip; it says so for accounts that are both. */
describe('DriverGoService.notify', () => {
  it('marks the alert as customer-side', async () => {
    const notifications = { sendPushNotification: jest.fn().mockResolvedValue({}) };
    const service = new DriverGoService({} as any, notifications as any);
    await (service as any).notify('usr-c', 'Driver arrived', 'Your driver is here.', { type: 'DRIVER_JOB_ARRIVED', driverBookingId: 'd1' }, 'DG-1');
    expect(notifications.sendPushNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'usr-c', data: { type: 'DRIVER_JOB_ARRIVED', driverBookingId: 'd1', audience: 'customer' } }),
    );
  });
});
