import { CheckoutService } from './checkout.service';
import { isAllowedReturnUrl, signCheckout, verifyCheckout } from './checkout-token';

const claims = {
  kind: 'booking' as const,
  id: 'book-1',
  orderId: 'order_abc',
  amountInPaise: 900000,
  currency: 'INR',
  customerProfileId: 'cust-1',
  userId: 'usr-1',
  returnUrl: 'weyro://payment-result',
};

describe('checkout links', () => {
  it('round-trips a signed link and rejects any change to it', () => {
    const token = signCheckout(claims);
    expect(verifyCheckout(token)).toMatchObject(claims);
    const [body, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...claims, amountInPaise: 100, expires: 9e9 })).toString('base64url');
    expect(verifyCheckout(`${forged}.${sig}`)).toBeNull();
    expect(verifyCheckout(`${body}.${sig[0] === 'x' ? 'y' : 'x'}${sig.slice(1)}`)).toBeNull();
    expect(verifyCheckout(undefined)).toBeNull();
  });

  it('rejects an expired link', () => {
    expect(verifyCheckout(signCheckout(claims, -1))).toBeNull();
  });

  it('only sends customers back to the app or a known web address', () => {
    expect(isAllowedReturnUrl('weyro://payment-result')).toBe(true);
    expect(isAllowedReturnUrl('exp://192.168.0.6:8081/--/payment-result')).toBe(true); // dev (tests run as non-production)
    expect(isAllowedReturnUrl('http://localhost:8081/payment-result')).toBe(true);
    expect(isAllowedReturnUrl('https://evil.example.com/steal')).toBe(false);
    expect(isAllowedReturnUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedReturnUrl('not a url')).toBe(false);
  });
});

describe('CheckoutService', () => {
  let payments: any;
  let spareParts: any;
  let prisma: any;
  let service: CheckoutService;
  const customer = { sub: 'usr-1', role: 'CUSTOMER', customerProfileId: 'cust-1' } as any;

  beforeEach(() => {
    payments = {
      createOrder: jest.fn().mockResolvedValue({ orderId: 'order_abc', amount: 9000, currency: 'INR', keyId: 'rzp_test_x' }),
      verifyPayment: jest.fn().mockResolvedValue({ status: 'CAPTURED' }),
    };
    spareParts = { verifyOrderPayment: jest.fn().mockResolvedValue({ status: 'PAID' }) };
    prisma = { sparePartOrder: { findUnique: jest.fn() } };
    service = new CheckoutService(prisma, payments, spareParts);
  });

  it('starts a booking payment through the existing order creation and returns a signed page link', async () => {
    const { checkoutUrl } = await service.start(customer, { bookingId: 'book-1', returnUrl: 'weyro://payment-result' });
    expect(payments.createOrder).toHaveBeenCalledWith({ bookingId: 'book-1' }, customer);
    const token = decodeURIComponent(new URL(checkoutUrl).searchParams.get('t') as string);
    expect(verifyCheckout(token)).toMatchObject({ kind: 'booking', id: 'book-1', orderId: 'order_abc', amountInPaise: 900000 });
  });

  it('refuses a return address outside the allow-list before creating anything', async () => {
    await expect(service.start(customer, { bookingId: 'book-1', returnUrl: 'https://evil.example.com' })).rejects.toThrow(
      'This return address is not allowed',
    );
    expect(payments.createOrder).not.toHaveBeenCalled();
  });

  it("refuses to start payment for someone else's parts order", async () => {
    prisma.sparePartOrder.findUnique.mockResolvedValue({ id: 'o1', customerId: 'cust-2', status: 'PENDING', gatewayOrderId: 'order_p' });
    await expect(service.start(customer, { sparePartOrderId: 'o1', returnUrl: 'weyro://x' })).rejects.toThrow(
      'You can only pay for your own orders',
    );
  });

  it("settles a booking via the existing checks, acting as the link's customer, and returns 'paid'", async () => {
    const next = await service.complete(signCheckout(claims), {
      razorpay_order_id: 'order_abc',
      razorpay_payment_id: 'pay_1',
      razorpay_signature: 'sig',
    });
    expect(payments.verifyPayment).toHaveBeenCalledWith(
      { bookingId: 'book-1', orderId: 'order_abc', paymentId: 'pay_1', signature: 'sig' },
      expect.objectContaining({ customerProfileId: 'cust-1', role: 'CUSTOMER' }),
    );
    expect(next).toBe('weyro://payment-result?status=paid&kind=booking&id=book-1');
  });

  it('settles a parts order through the parts verify', async () => {
    const token = signCheckout({ ...claims, kind: 'part', id: 'o1', orderId: 'order_p' });
    await service.complete(token, { razorpay_order_id: 'order_p', razorpay_payment_id: 'pay_2', razorpay_signature: 's' });
    expect(spareParts.verifyOrderPayment).toHaveBeenCalledWith('o1', 'cust-1', {
      razorpayOrderId: 'order_p',
      razorpayPaymentId: 'pay_2',
      razorpaySignature: 's',
    });
  });

  it("never marks paid when Razorpay reports an error, the order differs, or verification fails", async () => {
    const token = signCheckout(claims);
    expect(await service.complete(token, { 'error[description]': 'Card declined' })).toContain('status=failed');
    expect(
      await service.complete(token, { razorpay_order_id: 'order_other', razorpay_payment_id: 'p', razorpay_signature: 's' }),
    ).toContain('status=failed');
    payments.verifyPayment.mockRejectedValueOnce(new Error('Invalid payment signature'));
    expect(
      await service.complete(token, { razorpay_order_id: 'order_abc', razorpay_payment_id: 'p', razorpay_signature: 'bad' }),
    ).toContain('status=failed');
    expect(payments.verifyPayment).toHaveBeenCalledTimes(1);
  });

  it('a parts order counts as paid after an error only while it is PAID, not once it was refunded', async () => {
    const token = signCheckout({ ...claims, kind: 'part', id: 'o1', orderId: 'order_p' });
    const callback = { razorpay_order_id: 'order_p', razorpay_payment_id: 'pay_2', razorpay_signature: 's' };
    spareParts.verifyOrderPayment.mockRejectedValue(new Error('sold out'));
    prisma.sparePartOrder.findUnique.mockResolvedValue({ status: 'REFUNDED' });
    expect(await service.complete(token, callback)).toContain('status=failed');
    prisma.sparePartOrder.findUnique.mockResolvedValue({ status: 'PAID' });
    expect(await service.complete(token, callback)).toContain('status=paid');
  });

  it('a booking cancelled and refunded while paying never comes back as paid', async () => {
    const callback = { razorpay_order_id: 'order_abc', razorpay_payment_id: 'p', razorpay_signature: 's' };
    const stored = (status: string, booking = 'CANCELLED') =>
      (prisma.payment = { findFirst: jest.fn().mockResolvedValue({ status, booking: { status: booking } }) });
    // The check itself refused it.
    payments.verifyPayment.mockRejectedValueOnce(new Error('This booking was cancelled'));
    stored('REFUND_PENDING');
    expect(await service.complete(signCheckout(claims), callback)).toContain('status=failed');
    // The webhook settled and refunded it first, so the check had nothing left to do.
    payments.verifyPayment.mockResolvedValue({ status: 'IDEMPOTENT_NOOP' });
    stored('REFUNDED');
    expect(await service.complete(signCheckout(claims), callback)).toContain('status=failed');
    // Manual refunds: the money is still held, but it waits to go back.
    stored('CAPTURED');
    expect(await service.complete(signCheckout(claims), callback)).toContain('status=failed');
    // The same answer for money that was already paid out to the garage is still "paid".
    stored('RELEASED', 'COMPLETED');
    expect(await service.complete(signCheckout(claims), callback)).toContain('status=paid');
  });

  it('ignores a callback with a missing or forged link', async () => {
    expect(await service.complete('forged.token', { razorpay_order_id: 'order_abc' })).toBeNull();
    expect(payments.verifyPayment).not.toHaveBeenCalled();
  });

  it('renders the page with values escaped and refuses an invalid link', () => {
    const token = signCheckout({ ...claims, orderId: 'order_</script><b>' });
    const page = service.renderPage(token);
    expect(page?.html).not.toContain('</script><b>');
    expect(service.renderPage('bad.link')).toBeNull();
  });

  it("lets the page send the customer back only to the link's own return address", () => {
    expect(service.renderPage(signCheckout(claims))?.returnTarget).toBe('weyro:');
    expect(
      service.renderPage(signCheckout({ ...claims, returnUrl: 'http://localhost:8081/payment-result' }))?.returnTarget,
    ).toBe('http://localhost:8081');
  });
});
