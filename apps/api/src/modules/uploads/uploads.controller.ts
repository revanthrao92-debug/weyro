import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Post,
  Put,
  Query,
  Req,
  Res,
  Optional,
} from '@nestjs/common';
import { Throttle, ThrottlerException, ThrottlerStorage, getStorageToken } from '@nestjs/throttler';
import { withinLimit } from '../../common/throttling/socket-allowance';
import {
  STORAGE_SERVICE,
  StorageService,
} from './interfaces/storage.interface';
import {
  finalizeUploadSchema,
  FinalizeUploadDto,
  presignedUrlQuerySchema,
  PresignedUrlQueryDto,
} from './dto/presigned-url.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AuthUserPayload } from '../../common/types/auth-user-payload.type';
import { PrismaService } from '../../prisma/prisma.service';

const UPLOAD_FOLDERS = [
  'damage-requests',
  'vehicles',
  'avatars',
  'spare-parts',
  'verification-documents',
] as const;


/** Upload links per user per hour: far above real use (a few car photos per request). */
export const PRESIGNS_PER_HOUR = 120;
/**
 * Stored photos/documents per account (audit #37): far above real use, but one account can't fill
 * the bucket. Deleting a request, car or listing frees its files.
 */
export const MAX_FILES_PER_ACCOUNT = 500;

@Controller('uploads')
export class UploadsController {
  constructor(
    @Inject(STORAGE_SERVICE) private readonly storageService: StorageService,
    private readonly prisma: PrismaService,
    @Optional() @Inject(getStorageToken()) private readonly throttleStorage?: ThrottlerStorage,
  ) {}

  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Get('presigned-url')
  async getPresignedUrl(
    @CurrentUser() user: AuthUserPayload,
    @Query(new ZodValidationPipe(presignedUrlQuerySchema))
    query: PresignedUrlQueryDto,
  ) {
    // M15: 20/min alone allowed 28,800 upload links a day per user; each can leave a 10 MB raw file.
    if (!(await withinLimit(this.throttleStorage, `presign:${user.sub}`, PRESIGNS_PER_HOUR, 3_600_000))) {
      throw new ThrottlerException('Too many uploads in the last hour. Please try again later.');
    }
    await this.assertBelowFileCap(user.sub);
    const presigned = await this.storageService.getPresignedUploadUrl({
      filename: query.filename,
      contentType: query.contentType,
      folder: query.folder,
      fileSize: query.fileSize,
      ownerId: user.sub,
    });
    // The raw key is deleted by the cleanup a day later (see UploadsCleanupService).
    await this.prisma.pendingUpload.create({ data: { key: presigned.key } });
    return presigned;
  }

  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Post('finalize')
  async finalize(
    @CurrentUser() user: AuthUserPayload,
    @Body(new ZodValidationPipe(finalizeUploadSchema)) dto: FinalizeUploadDto,
  ) {
    const isOwnedKey = UPLOAD_FOLDERS.some((folder) =>
      dto.key.startsWith(`${folder}/${user.sub}/`),
    );

    if (!isOwnedKey || dto.key.includes('..')) {
      throw new ForbiddenException('You can only finalize your own uploads');
    }
    // Checked again here: links issued just below the cap must not all count (the raw file is
    // swept by the cleanup a day later).
    await this.assertBelowFileCap(user.sub);

    const finalized = await this.storageService.finalizeImage({
      key: dto.key,
      contentType: dto.contentType,
    });

    // H4: remember that this key was uploaded AND passed validation, so other
    // endpoints can accept it as a media reference.
    await this.prisma.uploadedObject.upsert({
      where: { key: finalized.key },
      update: { finalizedAt: new Date() },
      create: { key: finalized.key, ownerId: user.sub },
    });

    return finalized;
  }

  /**
   * Development-only local driver. The PUT body is captured by express.raw in
   * main.ts; finalize still validates the image signature and strips EXIF.
   */
  // The local driver is development-only and both routes require the
  // short-lived HMAC token embedded in the presigned URL.
  @Public()
  @Put('local-upload')
  async localUpload(
    @Query('key') key: string,
    @Query('token') token: string,
    @Req() req: any,
  ) {
    if (!this.storageService.receiveLocalUpload ||
        !this.storageService.verifyLocalKey) {
      throw new BadRequestException('Local uploads are not enabled');
    }
    if (!key || !token || !this.storageService.verifyLocalKey(key, token)) {
      throw new BadRequestException('Invalid or expired upload token');
    }
    await this.storageService.receiveLocalUpload(key, req.body);
    return { uploaded: true };
  }

  @Public()
  @Get('local-file')
  async localFile(
    @Query('key') key: string,
    @Query('token') token: string,
    @Res() res: any,
  ) {
    if (!this.storageService.readLocalFile ||
        !this.storageService.verifyLocalKey) {
      throw new BadRequestException('Local storage is not enabled');
    }
    if (!key || !token || !this.storageService.verifyLocalKey(key, token)) {
      throw new BadRequestException('Invalid or expired file token');
    }
    const file = await this.storageService.readLocalFile(key);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Cache-Control', 'private, max-age=0');
    // helmet's default (same-origin) stops browsers showing the photo inside the web app, which runs
    // on another origin. The signed, expiring token above is what protects the file.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.send(file.body);
  }

  /** Audit #37: an account stores at most MAX_FILES_PER_ACCOUNT finalized files. */
  private async assertBelowFileCap(userId: string): Promise<void> {
    if ((await this.prisma.uploadedObject.count({ where: { ownerId: userId } })) >= MAX_FILES_PER_ACCOUNT) {
      throw new ForbiddenException(
        `Your account has reached its limit of ${MAX_FILES_PER_ACCOUNT} photos. Remove old requests or listings, or contact support.`,
      );
    }
  }
}
