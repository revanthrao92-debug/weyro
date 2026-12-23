import { ensureCaptured } from './ensure-captured';

const pay = (status: string) => ({ id: 'pay_1', order_id: 'order_1', amount: 90000, currency: 'INR', status });

describe('ensureCaptured', () => {
  it('returns an already captured payment without calling the gateway', async () => {
    const gateway = { capturePayment: jest.fn() };
    await expect(ensureCaptured(gateway, pay('captured'), 90000, 'INR')).resolves.toMatchObject({ status: 'captured' });
    expect(gateway.capturePayment).not.toHaveBeenCalled();
  });

  it('captures an authorized payment for exactly the expected amount', async () => {
    const gateway = { capturePayment: jest.fn().mockResolvedValue(pay('captured')) };
    await ensureCaptured(gateway, pay('authorized'), 90000, 'INR');
    expect(gateway.capturePayment).toHaveBeenCalledWith('pay_1', 90000, 'INR');
  });

  it('refuses when the capture does not end captured, or the payment failed', async () => {
    const stillAuthorized = { capturePayment: jest.fn().mockResolvedValue(pay('authorized')) };
    await expect(ensureCaptured(stillAuthorized, pay('authorized'), 90000, 'INR')).rejects.toThrow(/not captured/);
    await expect(ensureCaptured({ capturePayment: jest.fn() }, pay('failed'), 90000, 'INR')).rejects.toThrow(/failed/);
  });
});
