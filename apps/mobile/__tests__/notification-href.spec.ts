import { notificationHref } from '../src/lib/notificationHref';

const UUID_B = 'd8d7a3ae-0653-4c7d-8350-9f5837cd08dd';
const UUID_R = '3f2b8c1e-9a4d-4e57-8c2f-1b6d5e4a3c21';

describe('notificationHref (in-app list and push taps)', () => {
  it('sends a customer to the booking and a provider to their quotes on QUOTATION_ACCEPTED', () => {
    const data = { type: 'QUOTATION_ACCEPTED', bookingId: UUID_B };
    expect(notificationHref(data, 'CUSTOMER')).toBe(`/booking/${UUID_B}`);
    expect(notificationHref(data, 'PROVIDER')).toBe('/my-quotes');
  });

  it('opens a new nearby request for the garage so it can quote', () => {
    expect(notificationHref({ type: 'new_request', requestId: UUID_R }, 'PROVIDER')).toBe(`/requests/${UUID_R}`);
  });

  it('opens the chat on a new-message alert, for both sides', () => {
    const data = { type: 'chat_message', threadId: UUID_R, messageId: UUID_B };
    expect(notificationHref(data, 'CUSTOMER')).toBe(`/messages/${UUID_R}`);
    expect(notificationHref(data, 'PROVIDER')).toBe(`/messages/${UUID_R}`);
    expect(notificationHref({ type: 'chat_message', threadId: '../admin-reports' }, 'CUSTOMER')).toBeNull();
  });

  it('prefers an explicit route and ignores empty payloads', () => {
    expect(notificationHref({ route: '/sos' }, 'CUSTOMER')).toBe('/sos');
    expect(notificationHref(null, 'CUSTOMER')).toBeNull();
    expect(notificationHref({}, 'CUSTOMER')).toBeNull();
  });
});
