type ChatSides = {
  customerId: string;
  customer?: { firstName: string } | null;
  provider?: { businessName: string } | null;
};

/**
 * Who the chat is with. Decided by whose chat it is, not by role: a "Both" account is the customer in
 * some chats and the business in others.
 */
export function chatName(thread: ChatSides | undefined, myCustomerId: string | undefined): string {
  if (!thread) return 'Conversation';
  return thread.customerId === myCustomerId
    ? (thread.provider?.businessName ?? 'Conversation')
    : (thread.customer?.firstName ?? 'Customer');
}
