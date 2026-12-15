// Same module mocks as request-cache.spec.ts: keep the hook file importable
// without react-query, the API client or the offline queue (AsyncStorage).
jest.mock('@tanstack/react-query', () => ({
  useQuery: (options: unknown) => options,
  useMutation: (options: unknown) => options,
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock('@/services/api-client', () => ({ apiClient: jest.fn() }), { virtual: true });
jest.mock(
  '@/services/offline-queue',
  () => ({ enqueueMutation: jest.fn(), isNetworkFailure: jest.fn(), randomId: jest.fn() }),
  { virtual: true },
);

// eslint-disable-next-line import/first
import { apiId } from '../src/hooks/useRequests';

const UUID = 'd8d7a3ae-0653-4c7d-8350-9f5837cd08dd';

/** Audit #43: deep-link ids reach the API path — only canonical UUIDs, encoded. */
describe('apiId path-segment guard (audit #43)', () => {
  it('passes a real UUID through', () => {
    expect(apiId(UUID)).toBe(UUID);
  });

  it('rejects a traversal id from a crafted deep link', () => {
    expect(() => apiId('../../quotations/my')).toThrow();
    expect(() => apiId('..%2F..%2Fquotations%2Fmy')).toThrow();
    expect(() => apiId(`${UUID}/extra`)).toThrow();
    expect(() => apiId('')).toThrow();
  });
});
