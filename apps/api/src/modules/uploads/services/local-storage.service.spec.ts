import { describe, it, expect, afterEach } from '@jest/globals';
import * as fs from 'fs/promises';
import * as path from 'path';
import sharp from 'sharp';
import { LocalStorageService } from './local-storage.service';

describe('LocalStorageService', () => {
  const keys: string[] = [];

  afterEach(async () => {
    for (const key of keys.splice(0)) {
      await fs.rm(path.resolve(process.cwd(), 'uploads', key), {
        force: true,
      });
    }
  });

  it('stores, validates and strips a real image', async () => {
    const service = new LocalStorageService();
    const presigned = await service.getPresignedUploadUrl({
      filename: 'photo.png',
      contentType: 'image/png',
      folder: 'avatars',
      ownerId: 'user-test',
    });
    keys.push(presigned.key);

    const original = await sharp({
      create: {
        width: 4,
        height: 4,
        channels: 3,
        background: { r: 20, g: 40, b: 60 },
      },
    })
      .png()
      .toBuffer();

    await service.receiveLocalUpload(presigned.key, original);
    const finalized = await service.finalizeImage({
      key: presigned.key,
      contentType: 'image/png',
    });

    keys.push(finalized.key);
    // BUG-31: the clean copy lives at its own key (same owner folder); the raw upload is gone.
    expect(finalized.key).not.toBe(presigned.key);
    expect(finalized.key.startsWith(presigned.key.replace(/\.png$/, ''))).toBe(true);
    await expect(service.readLocalFile(presigned.key)).rejects.toThrow();
    // C3: finalize hands back the key to store; the URL is only a short-lived preview.
    expect(finalized).not.toHaveProperty('fileUrl');
    expect(finalized.previewUrl).toContain('/api/v1/uploads/local-file?key=');

    const stored = await service.readLocalFile(finalized.key);
    expect(stored.contentType).toBe('image/png');
    expect(stored.body.length).toBeGreaterThan(0);

    // Re-using the still-valid upload link after finalize cannot touch the validated copy.
    await service.receiveLocalUpload(presigned.key, Buffer.from('not the cleaned image'));
    expect((await service.readLocalFile(finalized.key)).body.equals(stored.body)).toBe(true);
  });

  it('finalizing the same upload twice is a 400, not a 500', async () => {
    const service = new LocalStorageService();
    const presigned = await service.getPresignedUploadUrl({
      filename: 'twice.png',
      contentType: 'image/png',
      folder: 'damage-requests',
      ownerId: 'user-1',
    });
    keys.push(presigned.key);
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 0, g: 0, b: 0 } } })
      .png()
      .toBuffer();
    await service.receiveLocalUpload(presigned.key, png);
    const first = await service.finalizeImage({ key: presigned.key, contentType: 'image/png' });
    keys.push(first.key);

    await expect(service.finalizeImage({ key: presigned.key, contentType: 'image/png' })).rejects.toThrow(
      'Uploaded object is empty or missing',
    );
  });

  it('rejects a file whose bytes are not an allowed image', async () => {
    const service = new LocalStorageService();
    const presigned = await service.getPresignedUploadUrl({
      filename: 'fake.png',
      contentType: 'image/png',
      folder: 'avatars',
      ownerId: 'user-test',
    });
    keys.push(presigned.key);

    await service.receiveLocalUpload(
      presigned.key,
      Buffer.from('this is not an image'),
    );

    await expect(
      service.finalizeImage({
        key: presigned.key,
        contentType: 'image/png',
      }),
    ).rejects.toThrow('not a supported image');
  });

  it('refuses path traversal keys', async () => {
    const service = new LocalStorageService();
    await expect(
      service.receiveLocalUpload('../escape.png', Buffer.from([1, 2, 3])),
    ).rejects.toThrow('Invalid storage key');
  });
});
