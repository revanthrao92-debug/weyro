import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { S3StorageService } from './s3-storage.service';

/** BUG-31: the validated copy must not share a key with the still-valid presigned PUT. */
describe('S3StorageService.finalizeImage', () => {
  const uploadKey = 'damage-requests/user-1/1700000000000_abcd.png';
  let objects: Map<string, Buffer>;
  let service: S3StorageService;

  beforeEach(async () => {
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      .png()
      .toBuffer();
    objects = new Map([[uploadKey, png]]);
    service = new S3StorageService({ bucket: 'test', accessKey: 'a', secretKey: 'b', publicUrl: 'https://cdn.test' });
    (service as any).s3Client = {
      send: jest.fn(async (command: any) => {
        const key = command.input.Key;
        if (command instanceof HeadObjectCommand || command instanceof GetObjectCommand) {
          const body = objects.get(key);
          if (!body) throw Object.assign(new Error('NotFound'), { name: 'NotFound' });
          return { ContentLength: body.length, Body: { transformToByteArray: async () => body } };
        }
        if (command instanceof PutObjectCommand) return objects.set(key, command.input.Body), {};
        if (command instanceof DeleteObjectCommand) return objects.delete(key), {};
        throw new Error('unexpected command');
      }),
    };
  });

  it('writes the clean copy to its own key in the owner folder and deletes the raw upload', async () => {
    const result = await service.finalizeImage({ key: uploadKey, contentType: 'image/png' });

    expect(result.key).toBe('damage-requests/user-1/1700000000000_abcd_clean.png');
    expect(objects.has(uploadKey)).toBe(false);
    expect(objects.has(result.key)).toBe(true);
  });

  it('a second finalize of the same upload is a 400, not a 500', async () => {
    await service.finalizeImage({ key: uploadKey, contentType: 'image/png' });
    await expect(service.finalizeImage({ key: uploadKey, contentType: 'image/png' })).rejects.toThrow(
      'Uploaded object is empty or missing',
    );
  });
});
