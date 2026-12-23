import { Injectable, Logger, Inject } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { NotificationsService } from '../notifications/notifications.service';
import { OutboxService } from '../notifications/outbox.service';

/**
 * STEP 5 — Outbox worker. Every 10 s, drains until the backlog is empty
 * (time-boxed) through the NotificationsService deliverer. Replica-safe.
 * Sent stamps + retry backoff live inside OutboxService.drain itself.
 */
const DRAIN_JITTER_MS = 2_000;

@Injectable()
export class OutboxCronService {
  private readonly logger = new Logger(OutboxCronService.name);

  constructor(
    private readonly outbox: OutboxService,
    @Inject(NotificationsService)
    private readonly notifications?: NotificationsService,
  ) {
    if (this.outbox && this.notifications) {
      // Register the notifications module's deliverer so the outbox can hop
      // straight to a validated pipeline (in-app copy + push fan-out).
      const deliverer = this.notifications.deliverOutboxBatch;
      this.outbox.registerDeliverer((events) =>
        deliverer.call(this.notifications, events),
      );
    }
  }

  /** One drain at a time per process: a slow run must not overlap the next 10 s tick. */
  private running = false;

  @Cron(CronExpression.EVERY_10_SECONDS)
  async drain(): Promise<void> {
    if (!this.outbox || this.running) return;
    this.running = true;
    try {
      // Start at a random point in the first 2 s, so replicas (all on the same 10 s schedule)
      // don't drain at the same instant. Jitter + budget stay under the 10 s tick.
      await new Promise((resolve) => setTimeout(resolve, Math.random() * DRAIN_JITTER_MS));
      const delivered = await this.outbox.drain(100, 7_000);
      if (delivered > 0) {
        this.logger.log(`Outbox drained: ${delivered} event(s) delivered`);
      }
    } catch (err: any) {
      this.logger.error(`Outbox drain errored: ${err?.message ?? err}`);
    } finally {
      this.running = false;
    }
  }
}
