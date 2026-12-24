import { SUPPORT_WHATSAPP } from '../src/config/contact';
import { setDocumentsPrompt, takeDocumentsPrompt } from '../src/lib/documents-prompt';
import { documentsWhatsAppUrl } from '../src/lib/documents-whatsapp';
import { formatPhone } from '../src/utils/format';

const textOf = (url: string) => new URL(url).searchParams.get('text');

describe('documents by WhatsApp', () => {
  it('opens the business number with the details filled in and the owner name left blank', () => {
    const url = documentsWhatsAppUrl({ businessName: 'Sharma Motors', phone: '+919812345678' });
    expect(url.startsWith(`https://wa.me/${SUPPORT_WHATSAPP}?text=`)).toBe(true);
    expect(textOf(url)).toBe(
      'Hi Weyro, here are my documents for approval.\nBusiness: Sharma Motors\nRegistered phone: +919812345678\nOwner name:',
    );
  });

  it('fills in the owner name when it is saved', () => {
    const url = documentsWhatsAppUrl({ businessName: 'B', phone: '1', ownerName: 'Asha Rao' });
    expect(textOf(url)).toMatch(/\nOwner name: Asha Rao$/);
    expect(textOf(documentsWhatsAppUrl({ businessName: 'B', phone: '1', ownerName: null }))).toMatch(/\nOwner name:$/);
  });

  it('keeps a business name with & whole', () => {
    expect(textOf(documentsWhatsAppUrl({ businessName: 'A & R #1 Towing', phone: '1' }))).toContain(
      'Business: A & R #1 Towing\n',
    );
  });

  it('shows the number the way people write it', () => {
    expect(formatPhone(SUPPORT_WHATSAPP)).toBe('+91 90696 98484');
  });
});

describe('documents prompt after sign-up', () => {
  it('is off until sign-up sets it, and shows only once', () => {
    expect(takeDocumentsPrompt()).toBe(false);
    setDocumentsPrompt(true);
    expect(takeDocumentsPrompt()).toBe(true);
    expect(takeDocumentsPrompt()).toBe(false);
  });

  it('is cleared when sign-up fails', () => {
    setDocumentsPrompt(true);
    setDocumentsPrompt(false);
    expect(takeDocumentsPrompt()).toBe(false);
  });
});
