import { ConflictException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { OWED_PARTS_REFUND } from '../payments/refund-mode';
import { PrismaService } from '../../prisma/prisma.service';
import { SessionRevocationService } from '../../common/auth/session-revocation.service';
import { MEDIA_FOLDERS } from '../../common/media/media-key';
import { STORAGE_SERVICE, type StorageService } from '../uploads/interfaces/storage.interface';

const OPEN_BOOKING = ['CONFIRMED', 'PROVIDER_EN_ROUTE', 'IN_PROGRESS', 'DISPUTED'] as const;
const OPEN_DRIVER_BOOKING = ['REQUESTED', 'CONFIRMED', 'DRIVER_EN_ROUTE', 'ARRIVED', 'IN_PROGRESS', 'DISPUTED'] as const;
// CAPTURED = money held until the job is released to the provider; REFUND_PENDING = refund in flight.
const HELD_PAYMENT = ['AUTHORIZED', 'CAPTURED', 'REFUND_PENDING'] as const;

/**
 * Store-required "Delete my account" (Apple 5.1.1(v), Google Play account deletion).
 * Personal data is erased now; bookings, payments and orders stay (tax records) but no longer
 * point to a person. Refused while a job, payout, refund or paid parts order is still open.
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
    @Optional() private readonly revocation?: SessionRevocationService,
  ) {}

  async deleteAccount(userId: string): Promise<{ success: true }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { customerProfile: true, providerProfile: true },
    });
    if (!user || user.deletedAt) throw new NotFoundException('Account not found');
    if (user.role === 'ADMIN') throw new ConflictException('Admin accounts cannot be deleted from the app.');

    const customerId = user.customerProfile?.id;
    const providerId = user.providerProfile?.id;
    const owners = [customerId && { customerId }, providerId && { providerId }].filter(Boolean) as object[];

    const blocker = await this.findOpenWork(customerId, providerId, owners);
    if (blocker) throw new ConflictException(blocker);

    const now = new Date();
    const uploads = await this.prisma.uploadedObject.findMany({ where: { ownerId: userId }, select: { key: true } });
    // Unfinalized presigned uploads carry no owner, but every key is
    // <folder>/<userId>/…, so the user's raw originals (with GPS/EXIF) are
    // selectable by prefix and erased too.
    const pending = await this.prisma.pendingUpload.findMany({
      where: { OR: MEDIA_FOLDERS.map((folder) => ({ key: { startsWith: `${folder}/${userId}/` } })) },
      select: { key: true },
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          email: null,
          phone: `deleted:${userId}`, // phone is unique; frees the real number for a new sign-up
          passwordHash: crypto.randomBytes(32).toString('hex'),
          isActive: false,
          phoneVerified: false,
          emailVerified: false,
          deletedAt: now,
        },
      });
      await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
      await tx.pushToken.deleteMany({ where: { userId } });
      await tx.notification.deleteMany({ where: { userId } });
      await tx.oTP.deleteMany({ where: { phone: user.phone } });
      await tx.message.updateMany({ where: { senderId: userId }, data: { content: 'Message deleted', mediaUrls: [] } });

      if (customerId) {
        await tx.customerProfile.update({
          where: { id: customerId },
          data: { firstName: 'Deleted', lastName: 'user', avatarUrl: null, savedAddresses: Prisma.DbNull, deletedAt: now },
        });
        await tx.vehicle.updateMany({
          where: { customerId },
          data: { registrationNumber: 'DELETED', vinNumber: null, color: null, deletedAt: now },
        });
        await tx.serviceRequest.updateMany({
          where: { customerId, status: { in: ['DRAFT', 'OPEN', 'QUOTES_RECEIVED'] } },
          data: { status: 'CANCELLED' },
        });
        await tx.serviceRequest.updateMany({
          where: { customerId },
          // 0,0 rather than null: the columns are required; `location` is generated from them.
          data: {
            title: 'Deleted', // towing titles name the drop-off place; part names are typed
            address: 'Deleted',
            description: 'Deleted',
            latitude: 0,
            longitude: 0,
            dropoffAddress: null,
            dropoffLatitude: null,
            dropoffLongitude: null,
          },
        });
        // The delivery address typed at accept and the provider's notes can name or locate the person.
        await tx.booking.updateMany({ where: { customerId }, data: { completionNotes: null } });
        // An old signed checkout link must not settle an order for an erased account (audit #15).
        await tx.sparePartOrder.updateMany({
          where: { customerId, status: { in: ['PENDING', 'FAILED'] } },
          data: { status: 'CANCELLED', fulfillmentStatus: 'CANCELLED' },
        });
        await tx.requestMedia.deleteMany({ where: { request: { customerId } } });
        // Retained (delivered) parts orders are tax records, but they must stop
        // naming and locating the erased person. City/pincode stay for accounting.
        await tx.sparePartOrder.updateMany({
          where: { customerId },
          data: { shippingName: null, shippingPhone: null, shippingAddress: null },
        });
        // Driver Go trips stay as records too, without where the person was picked up or taken.
        await tx.driverBooking.updateMany({
          where: { customerId },
          data: {
            pickupAddress: 'Deleted',
            pickupLatitude: 0,
            pickupLongitude: 0,
            destinationAddress: null,
            destinationLatitude: null,
            destinationLongitude: null,
            notes: null,
            cancellationReason: null, // free text
          },
        });
      }

      if (providerId) {
        await tx.providerProfile.update({
          where: { id: providerId },
          data: {
            businessName: 'Deleted business',
            ownerName: null,
            description: '',
            phone: '',
            address: 'Deleted',
            verificationDocuments: Prisma.DbNull,
            auditorNotes: null,
            isAvailable: false,
            deletedAt: now,
          },
        });
        await tx.quotation.updateMany({ where: { providerId, status: 'PENDING' }, data: { status: 'WITHDRAWN' } });
        await tx.sparePart.updateMany({ where: { providerId }, data: { deletedAt: now, imageUrl: null } });
        await tx.driverProfile.updateMany({ where: { providerId }, data: { licenceNumber: null } });
      }

      await tx.auditLog.create({
        data: {
          actorId: userId,
          actorRole: user.role,
          action: 'user.delete_self',
          entityType: 'User',
          entityId: userId,
        },
      });
    });

    await this.revocation?.revokeUser(userId);

    // Files last: the rows no longer point at them. A registry row is dropped only
    // after its object was deleted; a failed key keeps its row and is re-driven by
    // UploadsCleanupService (finalized: deleted-account reaper; pending: 24 h sweep).
    const finalizedKeys = new Set(uploads.map((u) => u.key));
    const deletedFinalized: string[] = [];
    const deletedPending: string[] = [];
    for (const { key } of [...uploads, ...pending]) {
      try {
        await this.storage.deletePrivateObject(key);
        (finalizedKeys.has(key) ? deletedFinalized : deletedPending).push(key);
      } catch (err: any) {
        this.logger.warn(`Account ${userId}: could not delete file ${key}: ${err?.message ?? err}`);
      }
    }
    if (deletedFinalized.length) {
      await this.prisma.uploadedObject.deleteMany({
        where: { ownerId: userId, key: { in: deletedFinalized } },
      });
    }
    if (deletedPending.length) {
      await this.prisma.pendingUpload.deleteMany({ where: { key: { in: deletedPending } } });
    }

    return { success: true };
  }

  /** Plain-words reason the account can't be deleted yet, or null. */
  private async findOpenWork(customerId: string | undefined, providerId: string | undefined, owners: object[]) {
    if (owners.length === 0) return null;
    const either = { OR: owners };

    if (await this.prisma.booking.count({ where: { ...either, status: { in: [...OPEN_BOOKING] } } })) {
      return 'You have a job that is still in progress. Finish or cancel it first.';
    }
    if (await this.prisma.payment.count({ where: { status: { in: [...HELD_PAYMENT] }, booking: either } })) {
      return 'A payment or refund for one of your jobs is still being settled. Try again once it is done.';
    }
    if (
      await this.prisma.sparePartOrder.count({
        where: { ...either, status: 'PAID', fulfillmentStatus: { notIn: ['DELIVERED', 'CANCELLED'] } },
      })
    ) {
      return 'You have a parts order that is not delivered yet. Finish or cancel it first.';
    }
    // Only the buyer: the money goes back to them.
    if (customerId && (await this.prisma.sparePartOrder.count({ where: { customerId, ...OWED_PARTS_REFUND } }))) {
      return 'A refund for one of your parts orders is still on its way. Try again once you have it.';
    }
    const driverOwners = [customerId && { customerId }, providerId && { driverId: providerId }].filter(Boolean) as object[];
    if (await this.prisma.driverBooking.count({ where: { OR: driverOwners, status: { in: [...OPEN_DRIVER_BOOKING] } } })) {
      return 'You have a Driver Go trip that is still open. Finish or cancel it first.';
    }
    return null;
  }
}
