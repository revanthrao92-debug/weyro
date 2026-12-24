/** The order row settleSparePartOrderPayment reads back for its alerts, for unit tests with a fake database. */
export const paidOrderRow = (over: object = {}) => ({
  id: 'order-1',
  status: 'PAID',
  ref: 'O-261127-0007-3',
  quantity: 1,
  totalAmount: 749,
  sparePart: { name: 'Engine Air Filter' },
  customer: { userId: 'user-customer' },
  provider: { userId: 'user-dealer' },
  ...over,
});
