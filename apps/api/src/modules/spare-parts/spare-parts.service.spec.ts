import { paidOrderRow } from '../../test/paid-order';
import { SparePartsService } from './spare-parts.service';
import {
  PaymentGateway,
} from '../payments/interfaces/payment-gateway.interface';

describe('SparePartsService public projection', () => {
  let service: SparePartsService;
  let mockPrisma: any;
  const mockNotifications = {
    sendPushNotification: jest.fn(),
  };

  beforeEach(() => {
    mockPrisma = {
      // Audit #21: every account here is a real (non-demo) one.
      user: { findUnique: jest.fn().mockResolvedValue({ isDemo: false }) },
      sparePart: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({
          id: 'part-1',
          provider: { id: 'prov-1', businessName: 'Parts Co' },
        }),
        create: jest.fn(),
      },
    };
    service = new SparePartsService(mockPrisma, {
      verifyPaymentSignature: jest.fn(),
      createOrder: jest.fn(),
    } as unknown as PaymentGateway, mockNotifications as any, {
      enqueue: jest.fn().mockResolvedValue('obx'),
    } as any);
  });

  it('never selects KYC documents or user ids for the public list', async () => {
    await service.findAll({});

    const args = mockPrisma.sparePart.findMany.mock.calls[0][0];
    expect(args.include.provider.select).not.toHaveProperty(
      'verificationDocuments',
    );
    expect(args.include.provider.select).not.toHaveProperty('userId');
  });

  it('never selects KYC documents or user ids for public detail', async () => {
    await service.findOne('part-1');

    const args = mockPrisma.sparePart.findFirst.mock.calls[0][0];
    expect(args.include.provider.select).not.toHaveProperty(
      'verificationDocuments',
    );
    expect(args.include.provider.select).not.toHaveProperty('userId');
  });
});

describe('SparePartsService order flow', () => {
  const mockGateway = {
    createOrder: jest.fn(),
    verifyPaymentSignature: jest.fn(),
    verifyWebhookSignature: jest.fn(),
    refundPayment: jest.fn(),
    supportsServerBinding: jest.fn().mockReturnValue(true),
    fetchPayment: jest.fn().mockImplementation(async (_pid: string) => ({
      id: _pid,
      order_id: 'order_gw_1',
      amount: 299900,
      currency: 'INR',
      status: 'captured',
    })),
  } as unknown as PaymentGateway;

  let mockPrisma: any;
  let service: SparePartsService;
  const mockNotifications = {
    sendPushNotification: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma = {
      // Audit #21: every account here is a real (non-demo) one.
      user: { findUnique: jest.fn().mockResolvedValue({ isDemo: false }) },
      sparePart: {
        findFirst: jest.fn(),
        findUnique: jest.fn().mockResolvedValue({ name: 'Brake Pad' }),
        update: jest.fn(),
      },
      sparePartOrder: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'order-1',
          status: 'PAID',
          gatewayPaymentId: 'pay_1',
        }),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
        update: jest.fn(),
        // Like a database: a list of ids changes that many rows.
        updateMany: jest.fn(async ({ where }: any) => ({ count: where.id?.in?.length ?? 1 })),
        count: jest.fn().mockResolvedValue(0),
      },
      customerProfile: {
        findUnique: jest.fn().mockResolvedValue({ userId: 'user-cust' }),
      },
      providerProfile: {
        findUnique: jest.fn().mockResolvedValue({ userId: 'user-prov' }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn(async (fn: any) => fn(mockPrisma)),
    };
    service = new SparePartsService(mockPrisma, mockGateway, mockNotifications as any);
  });

  it('rejects orders that exceed available stock', async () => {
    mockPrisma.sparePart.findFirst.mockResolvedValue({
      id: 'part-1',
      price: 1000,
      stockQuantity: 1,
      providerId: 'prov-1',
      provider: { verificationStatus: 'VERIFIED', isAvailable: true },
    });

    await expect(
      service.createOrder('part-1', 'cust-1', { quantity: 3 }),
    ).rejects.toMatchObject({ status: 409 });
    expect(mockGateway.createOrder).not.toHaveBeenCalled();
  });

  it('rejects orders from an unverified dealer', async () => {
    mockPrisma.sparePart.findFirst.mockResolvedValue({
      id: 'part-1',
      price: 1000,
      stockQuantity: 5,
      providerId: 'prov-1',
      provider: { verificationStatus: 'PENDING', isAvailable: true },
    });

    await expect(
      service.createOrder('part-1', 'cust-1', { quantity: 1 }),
    ).rejects.toMatchObject({ status: 403 });
    expect(mockGateway.createOrder).not.toHaveBeenCalled();
  });

  it('rejects orders from a closed dealer', async () => {
    mockPrisma.sparePart.findFirst.mockResolvedValue({
      id: 'part-1',
      price: 1000,
      stockQuantity: 5,
      providerId: 'prov-1',
      provider: { verificationStatus: 'VERIFIED', isAvailable: false },
    });

    await expect(
      service.createOrder('part-1', 'cust-1', { quantity: 1 }),
    ).rejects.toMatchObject({ status: 409 });
    expect(mockGateway.createOrder).not.toHaveBeenCalled();
  });

  it('creates a pending order and a gateway order', async () => {
    mockPrisma.sparePart.findFirst.mockResolvedValue({
      id: 'part-1',
      price: 1499.5,
      stockQuantity: 5,
      providerId: 'prov-1',
      provider: { verificationStatus: 'VERIFIED', isAvailable: true },
    });
    (mockGateway.createOrder as jest.Mock).mockResolvedValue({
      orderId: 'order_gw_1',
      amount: 149950,
      currency: 'INR',
    });
    mockPrisma.sparePartOrder.create.mockResolvedValue({
      id: 'order-1',
      quantity: 2,
      totalAmount: 2999,
      currency: 'INR',
      gatewayOrderId: 'order_gw_1',
    });

    const result = await service.createOrder('part-1', 'cust-1', {
      quantity: 2,
      shippingName: 'Prod Test',
      shippingPhone: '9876500003',
      shippingAddress: '12th Main Road',
      shippingCity: 'Bengaluru',
      shippingPincode: '560038',
    });

    expect(result.razorpayOrderId).toBe('order_gw_1');
    expect(result.totalAmount).toBe(2999);
    expect(mockPrisma.sparePartOrder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'PENDING',
          gatewayOrderId: 'order_gw_1',
          shippingName: 'Prod Test',
          shippingPhone: '9876500003',
          shippingAddress: '12th Main Road',
          shippingCity: 'Bengaluru',
          shippingPincode: '560038',
        }),
      }),
    );
  });

  describe('an unpaid order already exists for this part', () => {
    const ship = { shippingName: 'Rohan', shippingPhone: '9845012345', shippingAddress: '12th Main', shippingCity: 'Bengaluru', shippingPincode: '560038' };
    const pending = (quantity: number) => ({ id: 'old-order', quantity, totalAmount: 749 * quantity, currency: 'INR', gatewayOrderId: 'order_gw_old', ...ship });
    beforeEach(() => {
      mockPrisma.sparePart.findFirst.mockResolvedValue({
        id: 'part-1', price: 749, stockQuantity: 10, kind: 'PART', providerId: 'prov-1',
        provider: { verificationStatus: 'VERIFIED', isAvailable: true },
      });
      (mockGateway.createOrder as jest.Mock).mockResolvedValue({ orderId: 'order_gw_new' });
      mockPrisma.sparePartOrder.create.mockResolvedValue({ id: 'new-order', quantity: 3, totalAmount: 2247, currency: 'INR', gatewayOrderId: 'order_gw_new' });
    });

    it('a plain retry reuses it (no duplicate charge)', async () => {
      mockPrisma.sparePartOrder.findFirst.mockResolvedValue(pending(1));
      const r = await service.createOrder('part-1', 'cust-1', { quantity: 1, ...ship });
      expect(r.razorpayOrderId).toBe('order_gw_old');
      expect(mockGateway.createOrder).not.toHaveBeenCalled();
      expect(mockPrisma.sparePartOrder.create).not.toHaveBeenCalled();
    });

    it('only an order with the same quantity, total and address counts as the same', async () => {
      mockPrisma.sparePartOrder.findFirst.mockResolvedValue(pending(3));
      await service.createOrder('part-1', 'cust-1', { quantity: 3, ...ship });
      expect(mockPrisma.sparePartOrder.findFirst.mock.calls[0][0].where).toMatchObject({ quantity: 3, totalAmount: 2247, ...ship });
    });

    it('a different one is cancelled and the new quantity is charged (was charged for 1 after asking for 3)', async () => {
      mockPrisma.sparePartOrder.findFirst.mockResolvedValue(null);
      mockPrisma.sparePartOrder.findMany.mockResolvedValue([{ id: 'old-order' }]);
      const r = await service.createOrder('part-1', 'cust-1', { quantity: 3, ...ship });
      expect(mockPrisma.sparePartOrder.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['old-order'] }, status: { in: ['PENDING', 'FAILED'] } },
        data: { status: 'CANCELLED', fulfillmentStatus: 'CANCELLED' },
      });
      expect(mockGateway.createOrder).toHaveBeenCalledWith(expect.objectContaining({ amountInPaise: 224700 }));
      expect(r.razorpayOrderId).toBe('order_gw_new');
    });

    it('sells nothing when the old order is paid at that very moment', async () => {
      mockPrisma.sparePartOrder.findFirst.mockResolvedValue(null);
      mockPrisma.sparePartOrder.findMany.mockResolvedValue([{ id: 'old-order' }]);
      mockPrisma.sparePartOrder.updateMany.mockResolvedValue({ count: 0 }); // the webhook just made it PAID
      await expect(service.createOrder('part-1', 'cust-1', { quantity: 3, ...ship })).rejects.toMatchObject({ status: 409 });
      expect(mockPrisma.sparePartOrder.create).not.toHaveBeenCalled();
    });

    it('sells nothing when the order it was going on with is paid at that very moment', async () => {
      mockPrisma.sparePartOrder.findFirst.mockResolvedValueOnce(pending(1)).mockResolvedValue(null);
      mockPrisma.sparePartOrder.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.createOrder('part-1', 'cust-1', { quantity: 1, ...ship })).rejects.toMatchObject({ status: 409 });
      expect(mockPrisma.sparePartOrder.create).not.toHaveBeenCalled();
    });
  });

  it('rejects payment verification with a bad signature', async () => {
    mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
      id: 'order-1',
      status: 'PENDING',
      customerId: 'cust-1',
      gatewayOrderId: 'order_gw_1',
      totalAmount: 2999,
      currency: 'INR',
      quantity: 1,
      sparePartId: 'part-1',
    });
    (mockGateway.verifyPaymentSignature as jest.Mock).mockReturnValue(false);

    await expect(
      service.verifyOrderPayment('order-1', 'cust-1', {
        razorpayOrderId: 'order_gw_1',
        razorpayPaymentId: 'pay_1',
        razorpaySignature: 'invalid-signature-value',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not decrement stock when verification fails', async () => {
    mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
      id: 'order-1',
      status: 'PENDING',
      customerId: 'cust-1',
      gatewayOrderId: 'order_gw_1',
      totalAmount: 2999,
      currency: 'INR',
      quantity: 1,
      sparePartId: 'part-1',
    });
    (mockGateway.verifyPaymentSignature as jest.Mock).mockReturnValue(false);

    await service
      .verifyOrderPayment('order-1', 'cust-1', {
        razorpayOrderId: 'order_gw_1',
        razorpayPaymentId: 'pay_1',
        razorpaySignature: 'invalid-signature-value',
      })
      .catch(() => undefined);

    expect(mockPrisma.sparePart.update).not.toHaveBeenCalled();
  });

  it('sold out just before payment: refunds the customer and says so, instead of failing forever', async () => {
    mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
      id: 'order-1', status: 'PENDING', customerId: 'cust-1', gatewayOrderId: 'order_gw_1',
      totalAmount: 2999, currency: 'INR', quantity: 1, sparePartId: 'part-1',
    });
    mockPrisma.auditLog = { create: jest.fn().mockResolvedValue({}) };
    (mockGateway.verifyPaymentSignature as jest.Mock).mockReturnValue(true);
    (mockGateway.refundPayment as jest.Mock).mockResolvedValue({ refundId: 'rf_1' });
    const tx = {
      sparePart: {
        findUnique: jest.fn().mockResolvedValue({ kind: 'PART' }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }), // nothing left
      },
      sparePartOrder: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

    await expect(
      service.verifyOrderPayment('order-1', 'cust-1', {
        razorpayOrderId: 'order_gw_1',
        razorpayPaymentId: 'pay_1',
        razorpaySignature: 'validsignature123',
      }),
    ).rejects.toThrow('sold out just before your payment went through');
    expect(mockGateway.refundPayment).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: 'pay_1', amountInPaise: 299900 }),
    );
    expect(mockPrisma.sparePartOrder.updateMany).toHaveBeenCalledWith({
      where: { id: 'order-1', status: 'CANCELLED' },
      data: { status: 'REFUNDED', refundedAt: expect.any(Date), gatewayPaymentId: 'pay_1' },
    });
  });

  it('order cancelled while the payment was finishing: says the money comes back, never "already paid"', async () => {
    mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
      id: 'order-1', status: 'PENDING', customerId: 'cust-1', gatewayOrderId: 'order_gw_1',
      totalAmount: 2999, currency: 'INR', quantity: 1, sparePartId: 'part-1',
    });
    (mockGateway.verifyPaymentSignature as jest.Mock).mockReturnValue(true);
    const tx = {
      sparePartOrder: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        findUnique: jest.fn().mockResolvedValue({ status: 'CANCELLED' }),
      },
    };
    mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(tx));
    const verify = () =>
      service.verifyOrderPayment('order-1', 'cust-1', {
        razorpayOrderId: 'order_gw_1',
        razorpayPaymentId: 'pay_1',
        razorpaySignature: 'validsignature123',
      });

    await expect(verify()).rejects.toThrow('cancelled before the payment finished');
    // The webhook settling it first is still a success.
    tx.sparePartOrder.findUnique.mockResolvedValue({ status: 'PAID' });
    await expect(verify()).resolves.toEqual({ id: 'order-1', status: 'ALREADY_PAID' });
  });

  it('marks the order paid and decrements stock with a valid signature', async () => {
    mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
      id: 'order-1',
      status: 'PENDING',
      customerId: 'cust-1',
      gatewayOrderId: 'order_gw_1',
      totalAmount: 2999,
      currency: 'INR',
      quantity: 2,
      sparePartId: 'part-1',
    });
    (mockGateway.verifyPaymentSignature as jest.Mock).mockReturnValue(true);
    const tx = {
      sparePart: {
        findUnique: jest.fn().mockResolvedValue({ kind: 'PART' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      sparePartOrder: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(paidOrderRow({ gatewayPaymentId: 'pay_1' })),
        update: jest.fn().mockResolvedValue({ id: 'order-1', status: 'PAID' }),
      },
      outboxEvent: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
    };
    mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

    const result = await service.verifyOrderPayment('order-1', 'cust-1', {
      razorpayOrderId: 'order_gw_1',
      razorpayPaymentId: 'pay_1',
      razorpaySignature: 'validsignature123',
    });

    expect(result.status).toBe('PAID');
    expect(tx.sparePart.findUnique).toHaveBeenCalled();
    expect(tx.sparePart.updateMany).toHaveBeenCalledWith({
      where: { id: 'part-1', stockQuantity: { gte: 2 } },
      data: { stockQuantity: { decrement: 2 } },
    });
    expect(tx.sparePartOrder.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PAID' }),
      }),
    );
  });

  it('BUG-02/03: a FAILED order paid by a later, only-authorized attempt is captured first, then marked paid', async () => {
    mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
      id: 'order-1', status: 'FAILED', customerId: 'cust-1', gatewayOrderId: 'order_gw_1',
      totalAmount: 2999, currency: 'INR', quantity: 1, sparePartId: 'part-1',
    });
    (mockGateway.verifyPaymentSignature as jest.Mock).mockReturnValue(true);
    (mockGateway.fetchPayment as jest.Mock).mockResolvedValueOnce({
      id: 'pay_9', order_id: 'order_gw_1', amount: 299900, currency: 'INR', status: 'authorized',
    });
    const capturePayment = jest.fn().mockResolvedValue({
      id: 'pay_9', order_id: 'order_gw_1', amount: 299900, currency: 'INR', status: 'captured',
    });
    (mockGateway as any).capturePayment = capturePayment;
    const tx = {
      sparePart: { findUnique: jest.fn().mockResolvedValue({ kind: 'PART' }), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      sparePartOrder: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(paidOrderRow({ gatewayPaymentId: 'pay_9' })),
        update: jest.fn().mockResolvedValue({ id: 'order-1', status: 'PAID' }),
      },
      outboxEvent: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
    };
    mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

    const result = await service.verifyOrderPayment('order-1', 'cust-1', {
      razorpayOrderId: 'order_gw_1', razorpayPaymentId: 'pay_9', razorpaySignature: 'validsignature123',
    });

    expect(capturePayment).toHaveBeenCalledWith('pay_9', 299900, 'INR');
    expect(result.status).toBe('PAID');
  });

  it('BUG-03: an authorized payment that cannot be captured is refused and nothing is settled', async () => {
    mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
      id: 'order-1', status: 'PENDING', customerId: 'cust-1', gatewayOrderId: 'order_gw_1',
      totalAmount: 2999, currency: 'INR', quantity: 1, sparePartId: 'part-1',
    });
    (mockGateway.verifyPaymentSignature as jest.Mock).mockReturnValue(true);
    (mockGateway.fetchPayment as jest.Mock).mockResolvedValueOnce({
      id: 'pay_9', order_id: 'order_gw_1', amount: 299900, currency: 'INR', status: 'authorized',
    });
    (mockGateway as any).capturePayment = jest.fn().mockRejectedValue(new Error('gateway down'));

    await expect(
      service.verifyOrderPayment('order-1', 'cust-1', {
        razorpayOrderId: 'order_gw_1', razorpayPaymentId: 'pay_9', razorpaySignature: 'validsignature123',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('packages are booked once regardless of requested quantity', async () => {
    mockPrisma.sparePart.findFirst.mockResolvedValue({
      id: 'pkg-1',
      kind: 'PACKAGE',
      price: 2500,
      stockQuantity: 1,
      providerId: 'prov-1',
      provider: { verificationStatus: 'VERIFIED', isAvailable: true },
    });
    (mockGateway.createOrder as jest.Mock).mockResolvedValue({
      orderId: 'order_gw_2',
      amount: 250000,
      currency: 'INR',
    });
    mockPrisma.sparePartOrder.create.mockResolvedValue({
      id: 'order-2',
      quantity: 1,
      totalAmount: 2500,
      currency: 'INR',
    });

    const result = await service.createOrder('pkg-1', 'cust-1', {
      quantity: 5,
    });

    expect(result.quantity).toBe(1);
    expect(mockPrisma.sparePartOrder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ quantity: 1 }),
      }),
    );
  });

  it('does not decrement stock for packages on successful payment', async () => {
    mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
      id: 'order-pkg',
      status: 'PENDING',
      customerId: 'cust-1',
      gatewayOrderId: 'order_gw_1',
      totalAmount: 2999,
      currency: 'INR',
      quantity: 1,
      sparePartId: 'pkg-1',
    });
    (mockGateway.verifyPaymentSignature as jest.Mock).mockReturnValue(true);
    const tx = {
      sparePart: {
        findUnique: jest.fn().mockResolvedValue({ kind: 'PACKAGE' }),
        update: jest.fn(),
      },
      sparePartOrder: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(paidOrderRow({ id: 'order-pkg' })),
        update: jest.fn().mockResolvedValue({ id: 'order-pkg', status: 'PAID' }),
      },
      outboxEvent: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
    };
    mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

    const result = await service.verifyOrderPayment('order-pkg', 'cust-1', {
      razorpayOrderId: 'order_gw_1',
      razorpayPaymentId: 'pay_pkg',
      razorpaySignature: 'validsignature123',
    });

    expect(result.status).toBe('PAID');
    expect(tx.sparePart.update).not.toHaveBeenCalled();
  });

  it('masks provider details in customer order history', async () => {
    mockPrisma.sparePartOrder.findMany.mockResolvedValue([]);
    await service.findMyOrders('cust-1');

    const args = mockPrisma.sparePartOrder.findMany.mock.calls[0][0];
    expect(args.select.sparePart.select).not.toHaveProperty('provider');
    expect(Object.keys(args.select)).not.toContain('providerId');
  });

  it("edit view: a dealer opens their own part with real stock, even when hidden; never another dealer's", async () => {
    mockPrisma.sparePart.findFirst = jest.fn().mockResolvedValue({ id: 'p1', stockQuantity: 20, isActive: false });
    await expect(service.findMineOne('prov-1', 'PROVIDER', 'p1')).resolves.toMatchObject({ stockQuantity: 20 });
    const where = mockPrisma.sparePart.findFirst.mock.calls[0][0].where;
    expect(where).toEqual({ id: 'p1', deletedAt: null, providerId: 'prov-1' }); // no isActive filter

    mockPrisma.sparePart.findFirst.mockResolvedValue(null);
    await expect(service.findMineOne('prov-2', 'PROVIDER', 'p1')).rejects.toThrow('not found');
    await expect(service.findMineOne(undefined, 'PROVIDER', 'p1')).rejects.toThrow('not found');
    expect(mockPrisma.sparePart.findFirst.mock.calls[2][0].where.providerId).toBe('none');
  });

  it('dealer order list shows customer names but no phone, user id, or gateway fields', async () => {
    mockPrisma.sparePartOrder.findMany.mockResolvedValue([
      {
        id: 'o1',
        customer: { firstName: 'A', lastName: 'B' },
        createdAt: new Date('2024-01-01T00:00:00Z'),
      },
    ]);
    const result = await service.findDealerOrders('prov-1', { status: 'PAID' });

    const args = mockPrisma.sparePartOrder.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({ providerId: 'prov-1', status: 'PAID' });
    expect(args.select.customer.select).toEqual({
      firstName: true,
      lastName: true,
    });
    expect(args.select).not.toHaveProperty('gatewayOrderId');
    expect(args.select).not.toHaveProperty('gatewayPaymentId');
    expect(result.items[0]).not.toHaveProperty('phone');
  });

  it("dealer to-do list: every paid order not yet delivered, whatever its step", async () => {
    mockPrisma.sparePartOrder.findMany.mockResolvedValue([]);
    await service.findDealerOrders('prov-1', { needsAction: true });

    const args = mockPrisma.sparePartOrder.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({
      providerId: 'prov-1',
      status: 'PAID',
      fulfillmentStatus: { notIn: ['DELIVERED', 'CANCELLED'] },
    });
  });

  describe('cancel and refund', () => {
    const pendingOrder = {
      id: 'order-1',
      deletedAt: null,
      customerId: 'cust-1',
      providerId: 'prov-1',
      provider: { verificationStatus: 'VERIFIED', isAvailable: true },
      sparePartId: 'part-1',
      quantity: 2,
      totalAmount: 3000,
      status: 'PENDING',
      gatewayPaymentId: null,
    };

    it('cancels a pending order owned by the customer', async () => {
      mockPrisma.sparePartOrder.findUnique.mockResolvedValue(pendingOrder);
      mockPrisma.sparePartOrder.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.cancelOrder('order-1', 'cust-1', false);

      expect(result).toEqual({ orderId: 'order-1', status: 'CANCELLED' });
      expect(mockPrisma.sparePartOrder.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', status: { in: ['PENDING', 'FAILED'] } },
        data: { status: 'CANCELLED' },
      });
    });

    it('refuses cancellation by a different customer', async () => {
      mockPrisma.sparePartOrder.findUnique.mockResolvedValue(pendingOrder);

      await expect(
        service.cancelOrder('order-1', 'cust-other', false),
      ).rejects.toMatchObject({ status: 403 });
      expect(mockPrisma.sparePartOrder.updateMany).not.toHaveBeenCalled();
    });

    it('treats repeated cancellation as idempotent', async () => {
      mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
        ...pendingOrder,
        status: 'CANCELLED',
      });

      const result = await service.cancelOrder('order-1', 'cust-1', false);

      expect(result.status).toBe('CANCELLED');
      expect(mockPrisma.sparePartOrder.updateMany).not.toHaveBeenCalled();
    });

    it('refuses to cancel a paid order (refund path instead)', async () => {
      mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
        ...pendingOrder,
        status: 'PAID',
      });

      await expect(
        service.cancelOrder('order-1', 'cust-1', false),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('refunds a paid part order and restores stock', async () => {
      mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
        ...pendingOrder,
        status: 'PAID',
        gatewayPaymentId: 'pay_1',
      });
      mockPrisma.sparePartOrder.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.sparePart.findUnique = jest
        .fn()
        .mockResolvedValue({ kind: 'PART' });
      mockPrisma.sparePart.update.mockResolvedValue({ stockQuantity: 5 });
      (mockGateway.refundPayment as jest.Mock).mockResolvedValue({
        refundId: 'rfnd_1',
        status: 'processed',
      });

      const result = await service.refundOrder('order-1');

      expect(result).toEqual({
        orderId: 'order-1',
        status: 'REFUNDED',
        refundId: 'rfnd_1',
      });
      expect(mockGateway.refundPayment).toHaveBeenCalledWith({
        paymentId: 'pay_1',
        amountInPaise: 300000,
        notes: expect.objectContaining({ orderId: 'order-1' }),
      });
      expect(mockPrisma.sparePart.update).toHaveBeenCalledWith({
        where: { id: 'part-1' },
        data: { stockQuantity: { increment: 2 } },
      });
    });

    it.each(['SHIPPED', 'DELIVERED'])('refunds a %s order but does not restock a part the customer has', async (fulfillmentStatus) => {
      mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
        ...pendingOrder,
        status: 'PAID',
        fulfillmentStatus,
        gatewayPaymentId: 'pay_1',
      });
      mockPrisma.sparePartOrder.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.sparePart.findUnique = jest.fn().mockResolvedValue({ kind: 'PART' });
      (mockGateway.refundPayment as jest.Mock).mockResolvedValue({ refundId: 'rfnd_2', status: 'processed' });

      await expect(service.refundOrder('order-1')).resolves.toMatchObject({ status: 'REFUNDED' });
      expect(mockGateway.refundPayment).toHaveBeenCalled();
      expect(mockPrisma.sparePart.update).not.toHaveBeenCalled();
    });

    it('does not restore stock when refunding a package', async () => {
      mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
        ...pendingOrder,
        status: 'PAID',
        gatewayPaymentId: 'pay_1',
      });
      mockPrisma.sparePartOrder.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.sparePart.findUnique = jest
        .fn()
        .mockResolvedValue({ kind: 'PACKAGE' });
      (mockGateway.refundPayment as jest.Mock).mockResolvedValue({
        refundId: 'rfnd_pkg',
        status: 'processed',
      });

      const result = await service.refundOrder('order-1');

      expect(result.status).toBe('REFUNDED');
      expect(mockPrisma.sparePart.update).not.toHaveBeenCalled();
    });

    it('refuses to refund an unpaid order', async () => {
      mockPrisma.sparePartOrder.findUnique.mockResolvedValue(pendingOrder);

      await expect(service.refundOrder('order-1')).rejects.toMatchObject({
        status: 409,
      });
      expect(mockGateway.refundPayment).not.toHaveBeenCalled();
    });

    it('reverts to PAID when the gateway refund fails', async () => {
      mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
        ...pendingOrder,
        status: 'PAID',
        gatewayPaymentId: 'pay_1',
      });
      mockPrisma.sparePartOrder.updateMany.mockResolvedValue({ count: 1 });
      (mockGateway.refundPayment as jest.Mock).mockRejectedValue(
        new Error('gateway down'),
      );

      await expect(service.refundOrder('order-1')).rejects.toThrow(
        'gateway down',
      );

      expect(mockPrisma.sparePartOrder.updateMany).toHaveBeenLastCalledWith({
        where: { id: 'order-1', status: 'REFUNDED' },
        data: { status: 'PAID', refundedAt: null },
      });
    });
  });

  describe('notifications', () => {
    const flushNotifications = () =>
      new Promise((resolve) => setImmediate(resolve));

    it('notifies the dealer when a new order is placed', async () => {
      mockPrisma.sparePart.findFirst.mockResolvedValue({
        id: 'part-1',
        name: 'Brake Pad',
        price: 1000,
        stockQuantity: 5,
        providerId: 'prov-1',
      provider: { verificationStatus: 'VERIFIED', isAvailable: true },
      });
      (mockGateway.createOrder as jest.Mock).mockResolvedValue({
        orderId: 'order_gw_1',
        amount: 200000,
        currency: 'INR',
      });
      mockPrisma.sparePartOrder.create.mockResolvedValue({
        id: 'order-1',
        sparePartId: 'part-1',
        customerId: 'cust-1',
        providerId: 'prov-1',
      provider: { verificationStatus: 'VERIFIED', isAvailable: true },
        quantity: 2,
        totalAmount: 2000,
        currency: 'INR',
      });

      await service.createOrder('part-1', 'cust-1', { quantity: 2 });
      await flushNotifications();

      expect(mockNotifications.sendPushNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-prov',
          data: expect.objectContaining({
            type: 'SPARE_PART_ORDER_PLACED',
            orderId: 'order-1',
          }),
        }),
      );
    });

    it('notifies both parties when payment is verified', async () => {
      mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        status: 'PENDING',
        customerId: 'cust-1',
        providerId: 'prov-1',
      provider: { verificationStatus: 'VERIFIED', isAvailable: true },
        gatewayOrderId: 'order_gw_1',
        quantity: 2,
        totalAmount: 2000,
        currency: 'INR',
        sparePartId: 'part-1',
      });
      (mockGateway.verifyPaymentSignature as jest.Mock).mockReturnValue(true);
      // H2: gateway fetch must agree with the order's amount (totalAmount: 2000)
      (mockGateway.fetchPayment as jest.Mock).mockResolvedValue({
        id: 'pay_1',
        order_id: 'order_gw_1',
        amount: 200000,
        currency: 'INR',
        status: 'captured',
      });
      const tx = {
        sparePart: {
          findUnique: jest.fn().mockResolvedValue({ kind: 'PART' }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        sparePartOrder: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findUniqueOrThrow: jest.fn().mockResolvedValue(paidOrderRow()),
          update: jest
            .fn()
            .mockResolvedValue({ id: 'order-1', status: 'PAID' }),
        },
        outboxEvent: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

      await service.verifyOrderPayment('order-1', 'cust-1', {
        razorpayOrderId: 'order_gw_1',
        razorpayPaymentId: 'pay_1',
        razorpaySignature: 'validsignature123',
      });
      await flushNotifications();

      expect(tx.outboxEvent.createMany).toHaveBeenCalledTimes(1);
      const alerts = tx.outboxEvent.createMany.mock.calls[0][0].data;
      expect(alerts.map((a: any) => a.payload.userId)).toEqual(['user-customer', 'user-dealer']);
    });

    it('notifies the dealer when a pending order is cancelled', async () => {
      mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        deletedAt: null,
        customerId: 'cust-1',
        providerId: 'prov-1',
      provider: { verificationStatus: 'VERIFIED', isAvailable: true },
        sparePartId: 'part-1',
        quantity: 1,
        totalAmount: 1000,
        status: 'PENDING',
      });
      mockPrisma.sparePartOrder.updateMany.mockResolvedValue({ count: 1 });

      await service.cancelOrder('order-1', 'cust-1', false);
      await flushNotifications();

      expect(mockNotifications.sendPushNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-prov',
          data: expect.objectContaining({
            type: 'SPARE_PART_ORDER_CANCELLED',
          }),
        }),
      );
    });

    it('notifies the customer when an order is refunded', async () => {
      mockPrisma.sparePartOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        deletedAt: null,
        customerId: 'cust-1',
        providerId: 'prov-1',
      provider: { verificationStatus: 'VERIFIED', isAvailable: true },
        sparePartId: 'part-1',
        quantity: 1,
        totalAmount: 1000,
        status: 'PAID',
        gatewayPaymentId: 'pay_1',
      });
      mockPrisma.sparePartOrder.updateMany.mockResolvedValue({ count: 1 });
      (mockGateway.refundPayment as jest.Mock).mockResolvedValue({
        refundId: 'rfnd_1',
        status: 'processed',
      });

      await service.refundOrder('order-1');
      await flushNotifications();

      expect(mockNotifications.sendPushNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-cust',
          data: expect.objectContaining({
            type: 'SPARE_PART_ORDER_REFUNDED',
          }),
        }),
      );
    });
  });

  describe('findOrderDetail role matrix', () => {
    const baseOrder = {
      id: 'order-1',
      deletedAt: null,
      customerId: 'cust-1',
      providerId: 'prov-1',
      provider: { verificationStatus: 'VERIFIED', isAvailable: true },
      quantity: 1,
      unitPrice: 100,
      totalAmount: 100,
      currency: 'INR',
      status: 'PAID',
      gatewayOrderId: 'order_gw',
      gatewayPaymentId: 'pay_1',
      paidAt: new Date(),
      createdAt: new Date(),
      sparePart: { id: 'part-1', name: 'Part', partNumber: 'P1', imageUrl: null },
      customer: { firstName: 'First', lastName: 'Last', user: { email: 'c@x.com', phone: '9999' } },
      provider: {
        businessName: 'Parts Co',
        verificationStatus: 'VERIFIED',
        avgRating: 4.6,
        completedJobs: 120,
        isAvailable: true,
      },
    };

    beforeEach(() => {
      mockPrisma.sparePartOrder.findUnique.mockImplementation(async () => ({
        ...baseOrder,
      }));
    });

    it('customer gets provider business name + badge but no gateway phone or ids', async () => {
      const detail = await service.findOrderDetail('order-1', {
        role: 'CUSTOMER',
        customerProfileId: 'cust-1',
        providerProfileId: null,
      });

      expect(detail.provider.businessName).toBe('Parts Co');
      expect(detail.provider.badge).toBe('PLATINUM');
      expect(detail).not.toHaveProperty('gatewayPaymentId');
      expect(detail).not.toHaveProperty('customerId');
      expect(detail).not.toHaveProperty('providerId');
    });

    it('dealer gets customer names but no gateway internals or provider block', async () => {
      const detail = await service.findOrderDetail('order-1', {
        role: 'PROVIDER',
        customerProfileId: null,
        providerProfileId: 'prov-1',
      });

      expect(detail.customer).toEqual({ firstName: 'First', lastName: 'Last' });
      expect((detail as any).customer.user).toBeUndefined();
      expect(detail).not.toHaveProperty('gatewayOrderId');
      expect(detail).not.toHaveProperty('provider');
    });

    it('BUG-24: says seller or buyer from ownership, so a provider who bought a part gets the buyer screen', async () => {
      const seller = await service.findOrderDetail('order-1', {
        role: 'BOTH',
        customerProfileId: 'cust-other',
        providerProfileId: 'prov-1',
      });
      const buyer = await service.findOrderDetail('order-1', {
        role: 'BOTH',
        customerProfileId: 'cust-1',
        providerProfileId: 'prov-other',
      });

      expect((seller as any).viewer).toBe('seller');
      expect((buyer as any).viewer).toBe('buyer');
    });

    it('admin gets the full reconciliation record including customer contact', async () => {
      const detail = await service.findOrderDetail('order-1', {
        role: 'ADMIN',
        customerProfileId: null,
        providerProfileId: null,
      });

      expect(detail.gatewayOrderId).toBe('order_gw');
      expect(detail.customerId).toBe('cust-1');
      expect(detail.provider).toBeDefined();
      expect((detail as any).customer?.user).toBeDefined();
    });

    it('rejects unrelated roles with 403', async () => {
      await expect(
        service.findOrderDetail('order-1', {
          role: 'CUSTOMER',
          customerProfileId: 'someone-else',
          providerProfileId: null,
        }),
      ).rejects.toMatchObject({ status: 403 });
    });
  });
});

describe('SparePartsService stock + / − buttons (stockDelta)', () => {
  const dealer = { role: 'PROVIDER', providerProfileId: 'prov-1', sub: 'user-1' };
  let stock: number;
  let prisma: any;
  let service: SparePartsService;
  beforeEach(() => {
    stock = 5;
    prisma = {
      // Audit #21: every account here is a real (non-demo) one.
      user: { findUnique: jest.fn().mockResolvedValue({ isDemo: false }) },
      sparePart: {
        findFirst: jest.fn().mockResolvedValue({ id: 'p1', providerId: 'prov-1', kind: 'PART' }),
        // Behaves like the database: conditional on the CURRENT stock.
        updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
          if (stock < where.stockQuantity.gte) return { count: 0 };
          stock += data.stockQuantity.increment;
          return { count: 1 };
        }),
        findUniqueOrThrow: jest.fn().mockImplementation(async () => ({ id: 'p1', stockQuantity: stock })),
        update: jest.fn(),
      },
    };
    service = new SparePartsService(prisma, {} as PaymentGateway, {} as any);
  });

  it('adds to the current stock, so a sale in between is not overwritten', async () => {
    stock = 4; // a customer's payment took one while the dealer looked at "5"
    const r = await service.update('p1', dealer, { stockDelta: 1 } as any);
    expect(r.stockQuantity).toBe(5); // sending "6" would have created a phantom unit
    expect(prisma.sparePart.update).not.toHaveBeenCalled();
  });

  it('− never takes stock below 0', async () => {
    stock = 0;
    await expect(service.update('p1', dealer, { stockDelta: -1 } as any)).rejects.toThrow('Stock is already 0');
    expect(stock).toBe(0);
  });

  it('refuses a stock change on a service package', async () => {
    prisma.sparePart.findFirst.mockResolvedValue({ id: 'p1', providerId: 'prov-1', kind: 'PACKAGE' });
    await expect(service.update('p1', dealer, { stockDelta: 1 } as any)).rejects.toThrow('no stock');
  });
});

describe('spare-parts routes (BUG-21)', () => {
  it('lets a BOTH account (verified dealer who also buys) create a listing, like edit and delete', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { SparePartsController } = require('./spare-parts.controller');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ROLES_KEY } = require('../../common/decorators/roles.decorator');
    const roles = Reflect.getMetadata(ROLES_KEY, SparePartsController.prototype.create);
    expect(roles).toEqual(expect.arrayContaining(['PROVIDER', 'BOTH']));
  });
});

describe('SparePartsService.updateFulfillment – suspended dealer (BUG-16)', () => {
  it('a suspended dealer cannot ship or advance a paid order', async () => {
    const prisma: any = {
      // Audit #21: every account here is a real (non-demo) one.
      user: { findUnique: jest.fn().mockResolvedValue({ isDemo: false }) },
      sparePartOrder: {
        findUnique: jest.fn().mockResolvedValue({ id: 'o1', providerId: 'prov-1', status: 'PAID', deletedAt: null }),
        updateMany: jest.fn(),
      },
      providerProfile: { findUnique: jest.fn().mockResolvedValue({ verificationStatus: 'SUSPENDED' }) },
    };
    const service = new SparePartsService(prisma, {} as PaymentGateway, {} as any);
    await expect(
      service.updateFulfillment('o1', { role: 'PROVIDER', providerProfileId: 'prov-1' }, { fulfillmentStatus: 'SHIPPED' } as any),
    ).rejects.toThrow('suspended');
    expect(prisma.sparePartOrder.updateMany).not.toHaveBeenCalled();
  });
});

describe('SparePartsService Batch E (audit #16, #26)', () => {
  const order = {
    id: 'o1', providerId: 'prov-1', customerId: 'cust-1', sparePartId: 'part-1', quantity: 1, totalAmount: 1500,
    status: 'PAID', fulfillmentStatus: 'PROCESSING', gatewayPaymentId: 'pay_1', deletedAt: null,
    customer: { userId: 'user-cust' }, sparePart: { name: 'Clutch plate' },
  };
  let prisma: any;
  let gateway: any;
  let notifications: any;
  let service: SparePartsService;

  beforeEach(() => {
    prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ isDemo: false }) },
      sparePart: { findUnique: jest.fn().mockResolvedValue({ kind: 'PART', name: 'Clutch plate' }), update: jest.fn() },
      sparePartOrder: {
        findUnique: jest.fn().mockResolvedValue(order),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ ...order, fulfillmentStatus: 'SHIPPED' }),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      customerProfile: { findUnique: jest.fn().mockResolvedValue({ userId: 'user-cust' }) },
      providerProfile: { findUnique: jest.fn().mockResolvedValue({ userId: 'user-prov', verificationStatus: 'VERIFIED' }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    gateway = { refundPayment: jest.fn().mockResolvedValue({ refundId: 'rfnd_9', status: 'processed' }) };
    notifications = { sendPushNotification: jest.fn().mockResolvedValue(undefined) };
    service = new SparePartsService(prisma, gateway, notifications);
  });

  it('#16: a fulfilment update only lands on the order state it was checked against', async () => {
    await service.updateFulfillment('o1', { role: 'PROVIDER', providerProfileId: 'prov-1' }, { status: 'SHIPPED' } as any);
    expect(prisma.sparePartOrder.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'o1', status: 'PAID', fulfillmentStatus: 'PROCESSING' } }),
    );
    expect(prisma.sparePartOrder.update).not.toHaveBeenCalled();
  });

  it('#16: a concurrent change (refund or another update) makes the update a 409, with no customer alert', async () => {
    prisma.sparePartOrder.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.updateFulfillment('o1', { role: 'PROVIDER', providerProfileId: 'prov-1' }, { status: 'SHIPPED' } as any),
    ).rejects.toMatchObject({ status: 409 });
    expect(notifications.sendPushNotification).not.toHaveBeenCalled();
  });

  it('#16: the refund claim includes the fulfilment state the restock decision was made on', async () => {
    await service.refundOrder('o1', 'admin-1');
    expect(prisma.sparePartOrder.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', status: 'PAID', fulfillmentStatus: 'PROCESSING' },
      data: expect.objectContaining({ status: 'REFUNDED' }),
    });
  });

  it('#16: if the dealer moved the order at the same moment, the admin is told to retry, not that it cannot be refunded', async () => {
    prisma.sparePartOrder.updateMany.mockResolvedValue({ count: 0 });
    prisma.sparePartOrder.findUnique
      .mockResolvedValueOnce(order)
      .mockResolvedValueOnce({ status: 'PAID' });
    await expect(service.refundOrder('o1', 'admin-1')).rejects.toMatchObject({
      status: 409,
      message: 'This order just changed. Refresh and try again.',
    });
    expect(gateway.refundPayment).not.toHaveBeenCalled();
  });

  it('#26: an admin parts refund writes an audit row with the admin, refund id and amount', async () => {
    await service.refundOrder('o1', 'admin-1');
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: {
        actorId: 'admin-1', actorRole: 'ADMIN', action: 'payment.spare_order_refund',
        entityType: 'SparePartOrder', entityId: 'o1', newValues: { refundId: 'rfnd_9', amount: 1500 },
      },
    });
  });
});
