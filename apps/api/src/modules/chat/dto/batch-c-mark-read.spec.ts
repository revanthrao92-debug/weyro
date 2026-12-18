import { markReadSchema } from './chat.dto';

/** Audit #28: the HTTP markRead array must carry the same cap as the socket schema (chat.gateway.ts). */
describe('markReadSchema messageIds bound (audit #28)', () => {
  const uuids = (n: number) =>
    Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);

  it('accepts 100 message ids', () => {
    expect(markReadSchema.safeParse({ messageIds: uuids(100) }).success).toBe(true);
  });

  it('rejects more than 100 message ids', () => {
    expect(markReadSchema.safeParse({ messageIds: uuids(101) }).success).toBe(false);
  });

  it('still accepts an omitted array', () => {
    expect(markReadSchema.safeParse({}).success).toBe(true);
  });
});
