/**
 * Review 2026-12-15 (audit #43): a crafted id from a deep link or push must not steer a
 * signed-in request to another endpoint, whichever hook builds the path.
 */
import { hasDotSegment } from '../src/services/api-client';

describe('api path guard', () => {
  it('refuses dot segments, also encoded or with backslashes', () => {
    for (const path of [
      '/bookings/../../admin/providers/x/verify/status',
      '/bookings/%2e%2e/admin/status',
      '/bookings/%2E%2E%2Fadmin/status',
      '/bookings/..\\admin',
      '/bookings/./x',
      '/bookings/%E0%A4%A',
    ]) {
      expect(hasDotSegment(path)).toBe(true);
    }
  });

  it('lets normal paths and query strings through', () => {
    for (const path of [
      '/bookings/0f8a2b6e-1c2d-4e5f-8a9b-0c1d2e3f4a5b/status',
      '/admin/lookup?ref=J-261127-0042-6',
      '/admin/records/J-261127.0042',
      '/spare-parts?search=..%20brake',
      '/uploads/presigned-url?filename=photo.v2.jpg',
    ]) {
      expect(hasDotSegment(path)).toBe(false);
    }
  });
});
