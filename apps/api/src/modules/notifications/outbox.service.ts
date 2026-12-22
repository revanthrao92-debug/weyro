import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * STEP 5 — Transactional outbox (writer + drain).
 *
 * Writer: `enqueue(tx, type, payload)` MUST run inside the SAME transaction
 * as the business change — a rolled-back tx deletes the enqueued row, so
 * notifications can never fire for work that did not happen.
 *
 * Drain: NotificationService registers itself as the deliverer
 * (`registerDeliverer`). The cron worker path (TasksModule) drains with the
 * registered handler — keeping the outbox decoupled from push internals.
 */

export type OutboxPayload = {
  userId?: string;
  title?: string;
  body?: string;
  data?: Record<string, unknown>;
  [key: string]: unknown;
};

export type OutboxEvent = { id: string; type: string; channel: string; payload: unknown };

/**
 * Delivers one claimed batch. Throwing retries the WHOLE batch, so do every fallible write before
 * sending anything (a push can't be unsent). One batch costs a few queries and one push request per
 * 100 messages, instead of 4 queries and a push request per event (load test 21 Dec: alerts were
 * minutes late at 400 active customers).
 */
export type OutboxDeliverer = (events: OutboxEvent[]) => Promise<void>;

export const OUTBOX_DELIVERER = 'OUTBOX_DELIVERER';

/** How long a claimed event stays invisible to other drains while it is delivered. */
const CLAIM_LEASE = '5 minutes';

type ClaimedEvent = {
  id: string;
  type: string;
  channel: string;
  payload: unknown;
  /** Already includes this claim. */
  attempts: number;
  maxAttempts: number;
  failedAt?: Date | null;
};

@Injectable()
export class OutboxService {
  private readonly logger = new Logger(OutboxService.name);
  private deliverer?: OutboxDeliverer;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(OUTBOX_DELIVERER) deliverer?: OutboxDeliverer,
  ) {
    if (deliverer) {
      this.registerDeliverer(deliverer);
    }
  }

  registerDeliverer(fn: OutboxDeliverer): void {
    this.deliverer = fn;
  }

  /** Write an outbox row inside the caller's transaction. */
  async enqueue(
    tx: Prisma.TransactionClient,
    type: string,
    payload: OutboxPayload,
    channel = 'expo-push',
    maxAttempts = 5,
  ): Promise<string> {
    const row = await tx.outboxEvent.create({
      data: {
        type,
        payload: payload as unknown as Prisma.InputJsonValue,
        channel,
        maxAttempts,
      },
    });
    return row.id;
  }

  /**
   * Write many outbox rows of one type in ONE insert, inside the caller's transaction
   * (the new-request fan-out pings up to 50 providers; one INSERT each made the request
   * transaction grow with provider density). Returns the number of rows written.
   */
  async enqueueMany(
    tx: Prisma.TransactionClient,
    type: string,
    payloads: OutboxPayload[],
    channel = 'expo-push',
    maxAttempts = 5,
  ): Promise<number> {
    if (payloads.length === 0) return 0;
    const { count } = await tx.outboxEvent.createMany({
      data: payloads.map((payload) => ({
        type,
        payload: payload as unknown as Prisma.InputJsonValue,
        channel,
        maxAttempts,
      })),
    });
    return count;
  }

  /**
   * Drain due events (called by the Tasks cron). Claims batches until none are
   * due or `budgetMs` has passed, so a backlog clears in one run instead of
   * one batch per minute. Safe to run on every replica at once (see `claim`).
   */
  async drain(batchSize = 100, budgetMs = 8_000): Promise<number> {
    if (!this.deliverer) {
      this.logger.warn('Outbox drain skipped — no deliverer registered yet.');
      return 0;
    }

    const deadline = Date.now() + budgetMs;
    let delivered = 0;
    while (Date.now() < deadline) {
      const batch = await this.claim(batchSize);
      if (batch.length) delivered += await this.deliverBatch(batch);
      if (batch.length < batchSize) break;
    }
    return delivered;
  }

  /**
   * Atomically claim up to `limit` due events. `FOR UPDATE SKIP LOCKED` keeps
   * concurrent replicas off the same rows, and pushing `nextAttemptAt` forward
   * leases them: if this process dies mid-delivery, they become due again after
   * CLAIM_LEASE and are retried (at-least-once delivery). The attempt is counted at claim time,
   * so an event that crashes the process still runs out of attempts instead of looping forever.
   */
  private claim(limit: number): Promise<ClaimedEvent[]> {
    // nextAttemptAt is TIMESTAMP (no zone) holding UTC, as Prisma writes it.
    return this.prisma.$queryRaw<ClaimedEvent[]>`
      UPDATE "outbox_events"
      SET "nextAttemptAt" = (now() AT TIME ZONE 'UTC') + ${CLAIM_LEASE}::interval,
          "attempts" = "attempts" + 1,
          -- Out of attempts (the last claim died mid-delivery): mark failed in the same write.
          "failedAt" = CASE WHEN "attempts" >= "maxAttempts" THEN now() AT TIME ZONE 'UTC' END,
          "lastError" = CASE WHEN "attempts" >= "maxAttempts" THEN 'gave up: delivery never finished' ELSE "lastError" END
      WHERE "id" IN (
        SELECT "id" FROM "outbox_events"
        WHERE "sentAt" IS NULL AND "failedAt" IS NULL
          AND "nextAttemptAt" <= (now() AT TIME ZONE 'UTC')
        ORDER BY "nextAttemptAt"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id", "type", "channel", "payload", "attempts", "maxAttempts", "failedAt"
    `.then((rows) => rows.filter((row) => !row.failedAt));
  }

  /**
   * Deliver one claimed batch and mark it sent in one write. On failure nothing is marked sent and
   * each event is rescheduled with its own backoff (or given up after its last attempt).
   * One batch in flight per drain: one pooled connection at a time, the rest stay for user requests.
   */
  private async deliverBatch(batch: ClaimedEvent[]): Promise<number> {
    try {
      await this.deliverer!(batch.map(({ id, type, channel, payload }) => ({ id, type, channel, payload })));
    } catch (err: any) {
      // One write per retry time (attempts are counted at claim), not one per event.
      const groups = new Map<number, string[]>(); // backoff ms (-1 = give up) -> ids
      for (const event of batch) {
        const key = event.attempts >= event.maxAttempts ? -1 : 30_000 * 2 ** Math.min(5, event.attempts - 1); // 30s…480s
        groups.set(key, [...(groups.get(key) ?? []), event.id]);
      }
      for (const [backoffMs, ids] of groups) {
        await this.prisma.outboxEvent.updateMany({
          where: { id: { in: ids } },
          data: {
            lastError: String(err?.message ?? err),
            ...(backoffMs < 0 ? { failedAt: new Date() } : { nextAttemptAt: new Date(Date.now() + backoffMs) }),
          },
        });
      }
      this.logger.warn(`Outbox batch of ${batch.length} failed: ${err?.message ?? err}`);
      return 0;
    }
    await this.prisma.outboxEvent.updateMany({
      where: { id: { in: batch.map((e) => e.id) } },
      data: { sentAt: new Date() },
    });
    return batch.length;
  }
}
