import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { AdvisoryLockService } from '../../prisma/advisory-lock.service';
import { STORAGE_SERVICE, type StorageService } from './interfaces/storage.interface';

/** Uploads not finalised within this time are abandoned (the upload link itself lives 5 minutes). */
export const ABANDONED_UPLOAD_MS = 24 * 60 * 60 * 1000;
// M15: 500 every 10 minutes (72,000 a day) keeps up with the presign limits; it was 200 an hour.
const BATCH = 500;

/**
 * Deletes raw uploads. Every presigned key is recorded in `pending_uploads`. A raw key is never
 * referenced: finalize stores the cleaned copy under its own key and deletes the raw one. What can
 * remain at a raw key is an abandoned upload, or a file re-sent with the still-valid link after
 * finalize, and both hold the original photo with its GPS/EXIF data. So once a row is older than a
 * day, this job deletes the object and the row. One replica at a time (advisory lock). Runs every 10 minutes.
 */
@Injectable()
export class UploadsCleanupService {
  private readonly logger = new Logger(UploadsCleanupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly advisoryLock: AdvisoryLockService,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async cleanupUnfinalized(now = new Date()): Promise<number> {
    if (!(await this.advisoryLock.tryLock('uploads-cleanup'))) return 0;
    let removed = 0;
    try {
      const abandoned = await this.prisma.pendingUpload.findMany({
        where: { createdAt: { lt: new Date(now.getTime() - ABANDONED_UPLOAD_MS) } },
        orderBy: { createdAt: 'asc' },
        take: BATCH,
        select: { key: true },
      });
      for (const { key } of abandoned) {
        try {
          await this.storage.deletePrivateObject(key); // a key that was never uploaded is a no-op
          await this.prisma.pendingUpload.delete({ where: { key } });
          removed += 1;
        } catch (err: any) {
          this.logger.warn(`Could not remove abandoned upload ${key}: ${err?.message ?? err}`); // retried next hour
        }
      }
      if (removed > 0) this.logger.log(`Removed ${removed} abandoned upload(s)`);
    } catch (err: any) {
      this.logger.error(`Uploads cleanup errored: ${err?.message ?? err}`, err?.stack);
    } finally {
      await this.advisoryLock.release('uploads-cleanup');
    }
    return removed;
  }

  /**
   * Re-drives finalized objects whose account was deleted: account deletion drops a
   * registry row only after its object delete succeeded, so rows of deleted users are
   * retryable tombstones (audit #25). Same batch size and one replica at a time.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async reapDeletedAccountObjects(): Promise<number> {
    if (!(await this.advisoryLock.tryLock('uploads-reap'))) return 0;
    let removed = 0;
    try {
      const orphaned = await this.prisma.uploadedObject.findMany({
        where: { owner: { deletedAt: { not: null } } },
        orderBy: { finalizedAt: 'asc' },
        take: BATCH,
        select: { key: true },
      });
      for (const { key } of orphaned) {
        try {
          await this.storage.deletePrivateObject(key);
          await this.prisma.uploadedObject.delete({ where: { key } });
          removed += 1;
        } catch (err: any) {
          this.logger.warn(`Could not reap deleted-account object ${key}: ${err?.message ?? err}`); // retried next run
        }
      }
      if (removed > 0) this.logger.log(`Reaped ${removed} object(s) of deleted accounts`);
    } catch (err: any) {
      this.logger.error(`Uploads reap errored: ${err?.message ?? err}`, err?.stack);
    } finally {
      await this.advisoryLock.release('uploads-reap');
    }
    return removed;
  }
}
