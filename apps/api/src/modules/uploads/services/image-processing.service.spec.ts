import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import {
  ImageProcessingService,
  MAX_IMAGE_SIDE,
  MAX_UPLOAD_FILE_SIZE,
  detectImageMime,
} from './image-processing.service';

const pad = (head: number[]) =>
  Buffer.concat([Buffer.from(head), Buffer.alloc(64, 0)]);

describe('ImageProcessingService — content validation', () => {
  const service = new ImageProcessingService();

  it('detects allowed image signatures', () => {
    expect(detectImageMime(pad([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(
      detectImageMime(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe('image/png');
    const webp = Buffer.concat([
      Buffer.from('RIFF'),
      Buffer.alloc(4),
      Buffer.from('WEBP'),
      Buffer.alloc(32),
    ]);
    expect(detectImageMime(webp)).toBe('image/webp');
    const heic = Buffer.concat([
      Buffer.alloc(4),
      Buffer.from('ftypheic'),
      Buffer.alloc(32),
    ]);
    expect(detectImageMime(heic)).toBe('image/heic');
  });

  it('rejects non-image bytes even when the declared type is an image', () => {
    const text = Buffer.from('MZ this is not an image at all, just text bytes');
    expect(detectImageMime(text)).toBeNull();
    expect(() => service.assertValidImage(text, 'image/jpeg')).toThrow(
      BadRequestException,
    );
  });

  it('rejects content that does not match the declared type', () => {
    const png = pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(() => service.assertValidImage(png, 'image/jpeg')).toThrow(
      /does not match/,
    );
  });

  it('never returns the original buffer when decoding fails', async () => {
    const junk = pad([0xff, 0xd8, 0xff, 0xe0]); // valid header, invalid content
    await expect(service.stripExif(junk)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('enforces the maximum file size', () => {
    expect(() => service.validateFileSize(MAX_UPLOAD_FILE_SIZE + 1)).toThrow(
      BadRequestException,
    );
  });

  // H7: a big photo must come out small, and decoding must not run unbounded in parallel.
  const jpeg = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: '#808080' } }).jpeg().toBuffer();

  it('shrinks a large photo to MAX_IMAGE_SIDE on its longest side', async () => {
    const out = await service.stripExif(await jpeg(6000, 4000)); // 24 Mpx, like a new iPhone
    const meta = await sharp(out).metadata();
    expect(meta.width).toBe(MAX_IMAGE_SIDE);
    expect(meta.height).toBe(Math.round((4000 * MAX_IMAGE_SIDE) / 6000));
  });

  it('keeps a small photo at its own size', async () => {
    const meta = await sharp(await service.stripExif(await jpeg(800, 600))).metadata();
    expect([meta.width, meta.height]).toEqual([800, 600]);
  });

  it('refuses images above 50 megapixels', async () => {
    await expect(service.stripExif(await jpeg(10000, 6000))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('decodes at most two images at the same time', async () => {
    const real = sharp.prototype.toBuffer;
    let running = 0;
    let peak = 0;
    const spy = jest.spyOn(sharp.prototype, 'toBuffer').mockImplementation(async function (this: sharp.Sharp) {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 20));
      running -= 1;
      return (real as any).call(this);
    } as any);
    const input = await jpeg(100, 100);
    try {
      await Promise.all(Array.from({ length: 6 }, () => service.stripExif(input)));
    } finally {
      spy.mockRestore();
    }
    expect(peak).toBe(2);
  });
});
