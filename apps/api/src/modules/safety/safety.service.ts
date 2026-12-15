import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import type { CreateBlockDto, CreateReportDto, ResolveReportDto } from './safety.dto';

/** Log marker a CloudWatch alarm can email on, so reports are seen within the 24 h Apple expects. */
export const CONTENT_REPORT_MARKER = 'CONTENT_REPORT';
export const REMOVED_MESSAGE = 'Removed by Weyro';

/**
 * Store rules (Apple guideline 1.2, Google UGC policy): users can report chat messages, reviews
 * and people, and block anyone they chat with; the admin removes reported content.
 */
@Injectable()
export class SafetyService {
  private readonly logger = new Logger(SafetyService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ── Reports ──────────────────────────────────────────────────────────────

  async report(user: AuthUserPayload, input: CreateReportDto) {
    const dto =
      input.targetType === 'THREAD'
        ? { ...input, targetType: 'USER' as const, targetId: await this.otherParty(user, input.targetId) }
        : input;
    await this.assertReportable(user, dto.targetType, dto.targetId);
    // One report per person per item; a repeat just returns the existing one.
    const report = await this.prisma.contentReport.upsert({
      where: { reporterId_targetType_targetId: { reporterId: user.sub, targetType: dto.targetType, targetId: dto.targetId } },
      update: {},
      create: { reporterId: user.sub, targetType: dto.targetType, targetId: dto.targetId, reason: dto.reason, details: dto.details },
    });
    this.logger.warn(`${CONTENT_REPORT_MARKER}: ${dto.targetType} ${dto.targetId} reported for ${dto.reason} (report ${report.id})`);
    return { id: report.id, status: report.status };
  }

  /** The reporter must be able to see what they report: their own chat, any public review, someone they chat with. */
  private async assertReportable(user: AuthUserPayload, type: string, id: string) {
    if (type === 'MESSAGE') {
      const message = await this.prisma.message.findFirst({
        where: { id, deletedAt: null },
        select: { senderId: true, thread: { select: { customer: { select: { userId: true } }, provider: { select: { userId: true } } } } },
      });
      const inThread = message && [message.thread.customer.userId, message.thread.provider.userId].includes(user.sub);
      if (!message || !inThread) throw new NotFoundException('Message not found');
      if (message.senderId === user.sub) throw new BadRequestException('You cannot report your own message');
      return;
    }
    if (type === 'REVIEW') {
      const review = await this.prisma.review.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
      if (!review) throw new NotFoundException('Review not found');
      return;
    }
    if (id === user.sub) throw new BadRequestException('You cannot report yourself');
    const exists = await this.prisma.user.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
    if (!exists) throw new NotFoundException('User not found');
  }

  // ── Blocks ───────────────────────────────────────────────────────────────

  async block(user: AuthUserPayload, dto: CreateBlockDto) {
    const blockedId = dto.threadId ? await this.otherParty(user, dto.threadId) : dto.userId!;
    if (blockedId === user.sub) throw new BadRequestException('You cannot block yourself');
    // A raw-userId block needs a real relationship, the same guarantee the threadId path
    // gets from otherParty; otherwise anyone could block (and probe) arbitrary accounts.
    if (!dto.threadId && !(await this.hasSharedHistory(user.sub, blockedId))) {
      throw new ForbiddenException('You can only block someone you have a conversation or job with');
    }
    const exists = await this.prisma.user.findUnique({ where: { id: blockedId }, select: { role: true } });
    if (!exists) throw new NotFoundException('User not found');
    if (exists.role === 'ADMIN') throw new ConflictException('Weyro support cannot be blocked');
    await this.prisma.userBlock.upsert({
      where: { blockerId_blockedId: { blockerId: user.sub, blockedId } },
      update: {},
      create: { blockerId: user.sub, blockedId },
    });
    return { blocked: true };
  }

  async unblock(user: AuthUserPayload, blockId: string) {
    const { count } = await this.prisma.userBlock.deleteMany({ where: { id: blockId, blockerId: user.sub } });
    if (count === 0) throw new NotFoundException('Block not found');
    return { blocked: false };
  }

  /** The people this user has blocked, by display name (no ids of other users beyond the block row). */
  async listBlocks(user: AuthUserPayload) {
    const blocks = await this.prisma.userBlock.findMany({ where: { blockerId: user.sub }, orderBy: { createdAt: 'desc' } });
    const people = await this.prisma.user.findMany({
      where: { id: { in: blocks.map((b) => b.blockedId) } },
      select: { id: true, customerProfile: { select: { firstName: true, lastName: true } }, providerProfile: { select: { businessName: true } } },
    });
    const name = (id: string) => {
      const p = people.find((x) => x.id === id);
      return p?.providerProfile?.businessName ?? ([p?.customerProfile?.firstName, p?.customerProfile?.lastName].filter(Boolean).join(' ') || 'Weyro user');
    };
    return { items: blocks.map((b) => ({ id: b.id, name: name(b.blockedId), createdAt: b.createdAt })) };
  }

  private async otherParty(user: AuthUserPayload, threadId: string): Promise<string> {
    const thread = await this.prisma.thread.findFirst({
      where: { id: threadId, deletedAt: null },
      select: { customer: { select: { userId: true } }, provider: { select: { userId: true } } },
    });
    if (!thread) throw new NotFoundException('Conversation not found');
    if (thread.customer.userId === user.sub) return thread.provider.userId;
    if (thread.provider.userId === user.sub) return thread.customer.userId;
    throw new NotFoundException('Conversation not found');
  }

  /** True when the two users face each other in a chat thread or a booking (either side). */
  private async hasSharedHistory(userId: string, otherId: string): Promise<boolean> {
    const faces = [
      { customer: { userId }, provider: { userId: otherId } },
      { customer: { userId: otherId }, provider: { userId } },
    ];
    const thread = await this.prisma.thread.findFirst({ where: { deletedAt: null, OR: faces }, select: { id: true } });
    if (thread) return true;
    const booking = await this.prisma.booking.findFirst({ where: { OR: faces }, select: { id: true } });
    return Boolean(booking);
  }

  // ── Admin ────────────────────────────────────────────────────────────────

  async listOpenReports() {
    const reports = await this.prisma.contentReport.findMany({ where: { status: 'OPEN' }, orderBy: { createdAt: 'asc' }, take: 100 });
    const items = await Promise.all(
      reports.map(async (r) => ({ ...r, preview: await this.preview(r.targetType, r.targetId) })),
    );
    return { items };
  }

  private async preview(type: string, id: string): Promise<string> {
    if (type === 'MESSAGE') return (await this.prisma.message.findUnique({ where: { id }, select: { content: true } }))?.content ?? '(gone)';
    if (type === 'REVIEW') {
      const r = await this.prisma.review.findUnique({ where: { id }, select: { rating: true, comment: true } });
      return r ? `★${r.rating} ${r.comment ?? ''}`.trim() : '(gone)';
    }
    const u = await this.prisma.user.findUnique({
      where: { id },
      select: { customerProfile: { select: { firstName: true, lastName: true } }, providerProfile: { select: { businessName: true } } },
    });
    return u?.providerProfile?.businessName ?? [u?.customerProfile?.firstName, u?.customerProfile?.lastName].filter(Boolean).join(' ') ?? '(gone)';
  }

  async resolve(adminId: string, reportId: string, dto: ResolveReportDto) {
    const report = await this.prisma.contentReport.findUnique({ where: { id: reportId } });
    if (!report) throw new NotFoundException('Report not found');
    if (report.status !== 'OPEN') throw new ConflictException('Report already handled');

    await this.prisma.$transaction(async (tx) => {
      if (dto.action === 'REMOVE_CONTENT') {
        if (report.targetType === 'MESSAGE') {
          await tx.message.update({ where: { id: report.targetId }, data: { content: REMOVED_MESSAGE, mediaUrls: [] } });
        } else if (report.targetType === 'REVIEW') {
          const review = await tx.review.update({ where: { id: report.targetId }, data: { status: 'REMOVED' }, select: { providerId: true } });
          const active = await tx.review.findMany({ where: { providerId: review.providerId, status: 'ACTIVE' }, select: { rating: true } });
          const avg = active.length ? Number((active.reduce((a, r) => a + r.rating, 0) / active.length).toFixed(1)) : 0;
          await tx.providerProfile.update({ where: { id: review.providerId }, data: { avgRating: avg, totalReviews: active.length } });
        } else {
          throw new BadRequestException('A reported person is handled by suspending the account, not by removing content');
        }
      }
      // Every other open report of the same item is settled by this decision.
      await tx.contentReport.updateMany({
        where: { targetType: report.targetType, targetId: report.targetId, status: 'OPEN' },
        data: { status: dto.action === 'REMOVE_CONTENT' ? 'ACTIONED' : 'DISMISSED', resolvedBy: adminId, resolvedAt: new Date() },
      });
      await tx.auditLog.create({
        data: {
          actorId: adminId,
          actorRole: 'ADMIN',
          action: dto.action === 'REMOVE_CONTENT' ? 'report.remove_content' : 'report.dismiss',
          entityType: report.targetType,
          entityId: report.targetId,
          newValues: { reportId: report.id, reason: report.reason },
        },
      });
    });
    return { id: report.id, status: dto.action === 'REMOVE_CONTENT' ? 'ACTIONED' : 'DISMISSED' };
  }
}
