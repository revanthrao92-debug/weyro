import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { AdvisoryLockService } from '../../prisma/advisory-lock.service';
import { env } from '../../config/env.config';

const LOCK = 'expiry';
/** Expired idempotency keys deleted per minute at most (10k/min outpaces any real write rate). */
const PRUNE_BATCH = 10_000;

@Injectable()
export class ExpiryCronService {
  private readonly logger = new Logger(ExpiryCronService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly advisoryLock: AdvisoryLockService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async handleExpiration() {
    // One replica per tick; the updates are idempotent, so this only saves load.
    if (!(await this.advisoryLock.tryLock(LOCK))) return;
    const now = new Date();

    try {
      // 1. Expire Service Requests past expiresAt
      const expiredRequests = await this.prisma.serviceRequest.updateMany({
        where: {
          status: { in: ['OPEN', 'QUOTES_RECEIVED'] },
          expiresAt: { lt: now },
        },
        data: {
          status: 'EXPIRED',
        },
      });

      if (expiredRequests.count > 0) {
        this.logger.log(`Expired ${expiredRequests.count} stale service request(s)`);
      }

      // 2. Expire pending quotations attached to expired or closed requests
      const expiredQuotes = await this.prisma.quotation.updateMany({
        where: {
          status: 'PENDING',
          request: {
            status: { in: ['EXPIRED', 'CANCELLED'] },
          },
        },
        data: {
          status: 'EXPIRED',
        },
      });

      if (expiredQuotes.count > 0) {
        this.logger.log(`Expired ${expiredQuotes.count} pending quotation(s)`);
      }

      // 3. Driver trips nobody accepted before their start time: expire them (frees the driver's slot)
      //    and tell the customer to book someone else.
      //    Skipped while Driver Go is switched off (FEATURE_DRIVER_GO): no Driver Go notifications.
      const unanswered = !env.FEATURE_DRIVER_GO ? [] : await this.prisma.driverBooking.findMany({
        where: { status: 'REQUESTED', startAt: { lt: now }, deletedAt: null },
        select: { id: true, ref: true, customer: { select: { userId: true } } },
        take: 200,
      });
      if (unanswered.length > 0) {
        await this.prisma.$transaction(async (tx) => {
          for (const trip of unanswered) {
            // Compare-and-set: a driver accepting at this moment wins.
            const moved = await tx.driverBooking.updateMany({
              where: { id: trip.id, status: 'REQUESTED' },
              data: { status: 'EXPIRED' },
            });
            if (moved.count === 0) continue;
            await tx.outboxEvent.create({
              data: {
                type: 'driver.trip_expired',
                payload: {
                  userId: trip.customer.userId,
                  title: 'No driver accepted your trip',
                  body: `The driver didn't respond before the start time. Please book another driver. Ref ${trip.ref}.`,
                  data: { type: 'DRIVER_JOB_EXPIRED', driverBookingId: trip.id, audience: 'customer' },
                },
              },
            });
          }
        });
        this.logger.log(`Expired ${unanswered.length} unanswered driver trip(s)`);
      }

      // 4. Forget idempotency keys past their 24 h life (the table otherwise grows forever).
      //    Bounded per run so a big backlog never becomes one long delete; uses the expiresAt index.
      //    expiresAt is a UTC timestamp without zone, as Prisma writes it.
      const pruned = await this.prisma.$executeRaw`
        DELETE FROM "idempotency_keys" WHERE "id" IN (
          SELECT "id" FROM "idempotency_keys"
          WHERE "expiresAt" < (now() AT TIME ZONE 'UTC')
          LIMIT ${PRUNE_BATCH}
        )`;
      if (pruned > 0) {
        this.logger.log(`Pruned ${pruned} expired idempotency key(s)`);
      }
    } catch (err: any) {
      this.logger.error(`Error executing expiration cron: ${err.message}`, err.stack);
    } finally {
      await this.advisoryLock.release(LOCK);
    }
  }
}
