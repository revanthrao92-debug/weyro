import { chatName } from '../src/lib/chatName';

const thread = {
  customerId: 'cust-1',
  customer: { firstName: 'Priya' },
  provider: { businessName: 'Sharma Motors' },
};

describe('chat title: the other person, decided by whose chat it is and not by role', () => {
  it('shows the business to the customer', () => {
    expect(chatName(thread, 'cust-1')).toBe('Sharma Motors');
  });

  it('shows the customer to the business, also when that account is a customer elsewhere (Both)', () => {
    expect(chatName(thread, undefined)).toBe('Priya');
    expect(chatName(thread, 'cust-of-the-garage-owner')).toBe('Priya');
  });

  it('has a plain title until the chat is loaded', () => {
    expect(chatName(undefined, 'cust-1')).toBe('Conversation');
  });
});
