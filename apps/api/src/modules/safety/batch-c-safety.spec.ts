import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { SafetyService } from './safety.service';

/** Audit #34: blocking by raw userId needs a real relationship; blocks stay impossible against strangers. */
describe('SafetyService.block relationship check (audit #34)', () => {
  let service: SafetyService;
  let mockPrisma: any;

  const caller = { sub: 'usr-1', role: 'CUSTOMER' } as any;

  beforeEach(() => {
    mockPrisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ role: 'CUSTOMER' }) },
      thread: { findFirst: jest.fn().mockResolvedValue(null) },
      booking: { findFirst: jest.fn().mockResolvedValue(null) },
      userBlock: { upsert: jest.fn().mockResolvedValue({}) },
      quotation: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn(async (fn: any) => fn(mockPrisma)),
    };
    service = new SafetyService(mockPrisma);
  });

  it('refuses a userId block with no shared thread or booking', async () => {
    await expect(service.block(caller, { userId: 'usr-stranger' })).rejects.toThrow(ForbiddenException);
    expect(mockPrisma.userBlock.upsert).not.toHaveBeenCalled();
  });

  it('allows a userId block when a chat thread faces the two users', async () => {
    mockPrisma.thread.findFirst.mockResolvedValue({ id: 't1' });
    await service.block(caller, { userId: 'usr-2' });
    expect(mockPrisma.userBlock.upsert).toHaveBeenCalled();
  });

  it('allows a userId block when a booking faces the two users', async () => {
    mockPrisma.booking.findFirst.mockResolvedValue({ id: 'b1' });
    await service.block(caller, { userId: 'usr-2' });
    expect(mockPrisma.userBlock.upsert).toHaveBeenCalled();
  });

  it('still refuses to block yourself', async () => {
    await expect(service.block(caller, { userId: 'usr-1' })).rejects.toThrow(BadRequestException);
  });
});
