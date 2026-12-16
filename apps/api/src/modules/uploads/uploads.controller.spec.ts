import { ThrottlerException, ThrottlerStorageService } from '@nestjs/throttler';
import { ForbiddenException } from '@nestjs/common';
import { MAX_FILES_PER_ACCOUNT, PRESIGNS_PER_HOUR, UploadsController } from './uploads.controller';
import { StorageService } from './interfaces/storage.interface';
import { S3StorageService } from './services/s3-storage.service';
import { presignedUrlQuerySchema } from './dto/presigned-url.dto';
import { AuthUserPayload } from '../../common/types/auth-user-payload.type';

const user = {
  sub: 'user-1',
  email: 'user@test.com',
  phone: '+919876543210',
  role: 'CUSTOMER',
} as AuthUserPayload;

describe('Uploads Module', () => {
  let controller: UploadsController;
  let mockStorage: jest.Mocked<StorageService>;
  let mockPrisma: { uploadedObject: { upsert: jest.Mock; count: jest.Mock }; pendingUpload: { create: jest.Mock } };

  beforeEach(() => {
    mockStorage = {
      getPresignedUploadUrl: jest.fn(),
      getPresignedDownloadUrl: jest.fn(),
      finalizeImage: jest.fn(),
    };

    mockPrisma = {
      uploadedObject: { upsert: jest.fn().mockResolvedValue({}), count: jest.fn().mockResolvedValue(0) },
      pendingUpload: { create: jest.fn().mockResolvedValue({}) },
    };
    controller = new UploadsController(mockStorage, mockPrisma as any);
  });

  describe('UploadsController', () => {
    it('#37: refuses a new upload link once the account stores MAX_FILES_PER_ACCOUNT files', async () => {
      mockStorage.getPresignedUploadUrl.mockResolvedValue({ uploadUrl: 'u', fileUrl: 'f', key: 'k', expiresInSeconds: 300 } as any);
      const ask = () =>
        controller.getPresignedUrl({ sub: 'user-9' } as any, { filename: 'a.jpg', contentType: 'image/jpeg', folder: 'damage-requests', fileSize: 1 } as any);
      mockPrisma.uploadedObject.count.mockResolvedValueOnce(MAX_FILES_PER_ACCOUNT - 1);
      await expect(ask()).resolves.toBeTruthy();
      mockPrisma.uploadedObject.count.mockResolvedValueOnce(MAX_FILES_PER_ACCOUNT);
      await expect(ask()).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.uploadedObject.count).toHaveBeenCalledWith({ where: { ownerId: 'user-9' } });
    });

    it('#37: finalize checks the cap again (links issued just below it must not all count)', async () => {
      mockPrisma.uploadedObject.count.mockResolvedValueOnce(MAX_FILES_PER_ACCOUNT);
      await expect(
        controller.finalize({ sub: 'user-9' } as any, { key: 'damage-requests/user-9/a.jpg', contentType: 'image/jpeg' } as any),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockStorage.finalizeImage).not.toHaveBeenCalled();
    });

    it('M15: refuses upload links past the hourly cap per user', async () => {
      const storage = new ThrottlerStorageService();
      const ctrl = new UploadsController(mockStorage, mockPrisma as any, storage);
      mockStorage.getPresignedUploadUrl.mockResolvedValue({ uploadUrl: 'u', fileUrl: 'f', key: 'k', expiresInSeconds: 300 } as any);
      const ask = (sub: string) =>
        ctrl.getPresignedUrl({ sub } as any, { filename: 'a.jpg', contentType: 'image/jpeg', folder: 'damage-requests', fileSize: 1 } as any);
      for (let i = 0; i < PRESIGNS_PER_HOUR; i++) await ask('user-1');
      await expect(ask('user-1')).rejects.toBeInstanceOf(ThrottlerException);
      await expect(ask('user-2')).resolves.toBeTruthy(); // per user
      storage.onApplicationShutdown();
    });

    it('serves a signed local photo that the web app (another origin) may display', async () => {
      const storage = {
        ...mockStorage,
        verifyLocalKey: jest.fn().mockReturnValue(true),
        readLocalFile: jest.fn().mockResolvedValue({ body: Buffer.from('jpg'), contentType: 'image/jpeg' }),
      } as any;
      const ctrl = new UploadsController(storage, {} as any);
      const res = { setHeader: jest.fn(), send: jest.fn() };

      await ctrl.localFile('damage-requests/u1/a.jpg', 'tok', res);

      expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'image/jpeg');
      expect(res.setHeader).toHaveBeenCalledWith('Cross-Origin-Resource-Policy', 'cross-origin');
      expect(res.send).toHaveBeenCalled();
    });

    it('refuses a local photo with a bad token', async () => {
      const storage = { ...mockStorage, verifyLocalKey: jest.fn().mockReturnValue(false), readLocalFile: jest.fn() } as any;
      const ctrl = new UploadsController(storage, {} as any);
      await expect(ctrl.localFile('k', 'bad', { setHeader: jest.fn(), send: jest.fn() })).rejects.toThrow('Invalid or expired file token');
      expect(storage.readLocalFile).not.toHaveBeenCalled();
    });

    it('generates presigned PUT URL for valid image/jpeg', async () => {
      mockStorage.getPresignedUploadUrl.mockResolvedValue({
        uploadUrl: 'https://s3.amazonaws.com/bucket/key?sig=123',
        fileUrl: 'https://cdn.weyro.in/damage-requests/key.jpg',
        key: 'damage-requests/key.jpg',
        expiresInSeconds: 300,
      });

      const result = await controller.getPresignedUrl(user, {
        filename: 'bumper.jpg',
        contentType: 'image/jpeg',
        folder: 'damage-requests',
        fileSize: 1024,
      });

      expect(mockStorage.getPresignedUploadUrl).toHaveBeenCalledWith({
        filename: 'bumper.jpg',
        contentType: 'image/jpeg',
        folder: 'damage-requests',
        fileSize: 1024,
        ownerId: 'user-1',
      });
      expect(result.uploadUrl).toContain('https://s3.amazonaws.com');
      // Recorded so the hourly cleanup deletes the raw upload (GPS/EXIF) a day later.
      expect(mockPrisma.pendingUpload.create).toHaveBeenCalledWith({ data: { key: 'damage-requests/key.jpg' } });
    });

    it('rejects disallowed content types', () => {
      expect(
        presignedUrlQuerySchema.safeParse({
          filename: 'malware.exe',
          contentType: 'application/x-msdownload',
          fileSize: 1024,
        }).success,
      ).toBe(false);

      expect(
        presignedUrlQuerySchema.safeParse({
          filename: 'document.pdf',
          contentType: 'application/pdf',
          fileSize: 1024,
        }).success,
      ).toBe(false);
    });

    it('rejects empty filenames and oversized files', () => {
      expect(
        presignedUrlQuerySchema.safeParse({
          filename: '',
          contentType: 'image/png',
          fileSize: 1024,
        }).success,
      ).toBe(false);

      expect(
        presignedUrlQuerySchema.safeParse({
          filename: 'photo.png',
          contentType: 'image/png',
          fileSize: 11 * 1024 * 1024,
        }).success,
      ).toBe(false);
    });

    it('finalizes only keys owned by the caller', async () => {
      mockStorage.finalizeImage.mockResolvedValue({
        previewUrl: 'https://cdn.weyro.in/damage-requests/user-1/key.jpg?sig=1',
        key: 'damage-requests/user-1/key.jpg',
      });

      const result = await controller.finalize(user, {
        key: 'damage-requests/user-1/key.jpg',
        contentType: 'image/jpeg',
      });

      expect(result.key).toBe('damage-requests/user-1/key.jpg');

      await expect(
        controller.finalize(user, {
          key: 'damage-requests/other-user/key.jpg',
          contentType: 'image/jpeg',
        }),
      ).rejects.toThrow(ForbiddenException);
      // Only the caller's own key was recorded; the foreign key was refused.
      expect(mockPrisma.uploadedObject.upsert).toHaveBeenCalledTimes(1);
    });

    it('H4: records the finalized key against its owner', async () => {
      mockStorage.finalizeImage.mockResolvedValue({
        previewUrl: 'https://cdn.weyro.in/x?sig=1',
        key: 'damage-requests/user-1/key.jpg',
      });

      await controller.finalize(user, {
        key: 'damage-requests/user-1/key.jpg',
        contentType: 'image/jpeg',
      });

      expect(mockPrisma.uploadedObject.upsert).toHaveBeenCalledWith({
        where: { key: 'damage-requests/user-1/key.jpg' },
        update: { finalizedAt: expect.any(Date) },
        create: { key: 'damage-requests/user-1/key.jpg', ownerId: 'user-1' },
      });
    });
  });

  describe('S3StorageService', () => {
    it('generates a key and withholds a working URL until finalize', async () => {
      const s3Service = new S3StorageService({
        bucket: 'weyro-prod-media',
        region: 'ap-south-1',
        publicUrl: 'https://cdn.weyro.in',
        accessKey: 'test_access_key',
        secretKey: 'test_secret_key',
      });

      const result = await s3Service.getPresignedUploadUrl({
        filename: 'dent.png',
        contentType: 'image/png',
        folder: 'damage-requests',
      });

      expect(result.key).toMatch(/^damage-requests\/\d+_[a-f0-9]+\.png$/);
      expect(result.fileUrl).toBe('');
      expect(result.uploadUrl).toBeDefined();
    });
  });
});
