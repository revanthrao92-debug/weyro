import { SUPPORT_WHATSAPP } from '@/config/contact';

/** WhatsApp chat with Weyro, message filled in. Nothing else about the account goes in it. */
export function documentsWhatsAppUrl(provider: {
  businessName: string;
  phone: string;
  ownerName?: string | null;
}): string {
  const message = [
    'Hi Weyro, here are my documents for approval.',
    `Business: ${provider.businessName}`,
    `Registered phone: ${provider.phone}`,
    `Owner name: ${provider.ownerName ?? ''}`.trimEnd(), // blank for them to fill in when we don't have it
  ].join('\n');
  return `https://wa.me/${SUPPORT_WHATSAPP}?text=${encodeURIComponent(message)}`;
}
