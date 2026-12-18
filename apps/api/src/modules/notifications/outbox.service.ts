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

export type OutboxDeliverer = (
  event: { id: string; type: string; channel: string; payload: unknown },
) => Promise<void>;

export const OUTBOX_DELIVERER = 'OUTBOX_DELIVERER';

/**
 * Deliveries in flight per drain. Keeps most of the per-task pool (DATABASE_POOL_MAX=8) for user
 * requests. Pushes are HTTP-bound, so 5 at ~200 ms each is still ~25/s per replica.
 */
export const DRAIN_CONCURRENCY = 5;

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
  async drain(batchSize = 50, budgetMs = 8_000): Promise<number> {
    if (!this.deliverer) {
      this.logger.warn('Outbox drain skipped — no deliverer registered yet.');
      return 0;
    }

    const deadline = Date.now() + budgetMs;
    let delivered = 0;
    while (Date.now() < deadline) {
      const batch = await this.claim(batchSize);
      delivered += await this.deliverAll(batch);
      if (batch.length < batchSize) break;
    }
    return delivered;
  }

  /**
   * Deliver a claimed batch, at most DRAIN_CONCURRENCY at a time. Each delivery runs a few
   * queries; starting all 50 at once took every pooled connection and stalled user requests
   * for the length of the drain (load test: ~10x p99 every 10 s).
   */
  private async deliverAll(batch: ClaimedEvent[]): Promise<number> {
    let next = 0;
    let delivered = 0;
    const worker = async () => {
      while (next < batch.length) {
        if (await this.deliverOne(batch[next++])) delivered += 1;
      }
    };
    await Promise.all(Array.from({ length: Math.min(DRAIN_CONCURRENCY, batch.length) }, worker));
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

  /** Deliver one claimed event; on failure schedule a retry with backoff. Returns true if sent. */
  private async deliverOne(event: ClaimedEvent): Promise<boolean> {
    try {
      await this.deliverer!(event);
      await this.prisma.outboxEvent.update({
        where: { id: event.id },
        data: { sentAt: new Date() },
      });
      return true;
    } catch (err: any) {
      const attempts = event.attempts; // counted when claimed
      const terminal = attempts >= event.maxAttempts;
      const backoffMs = 30_000 * 2 ** Math.min(5, attempts - 1); // 30s…480s
      await this.prisma.outboxEvent.update({
        where: { id: event.id },
        data: {
          lastError: String(err?.message ?? err),
          ...(terminal
            ? { failedAt: new Date() }
            : { nextAttemptAt: new Date(Date.now() + backoffMs) }),
        },
      });
      this.logger.warn(
        `Outbox ${event.id} (${event.type}) attempt ${attempts}/${event.maxAttempts} failed: ${err?.message ?? err}`,
      );
      return false;
    }
  }
}
