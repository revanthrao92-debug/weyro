// Keep the screen file importable in unit tests: no router, icons, UI kit or API client.
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));
jest.mock('lucide-react-native', () => ({ Check: 'Check' }));
jest.mock(
  '@/components/ui',
  () => ({
    Button: 'Button',
    Input: 'Input',
    PageHeader: 'PageHeader',
    PressableScale: 'PressableScale',
    ScreenContainer: 'ScreenContainer',
  }),
  { virtual: true },
);
jest.mock('@/services/api-client', () => ({ apiClient: jest.fn() }), { virtual: true });
// @/theme pulls in react-native-reanimated (native worklets); the validator needs no styling.
jest.mock(
  '@/theme',
  () => {
    const anyObj = () => new Proxy({}, { get: () => anyObj() as unknown });
    return { palette: anyObj(), spacing: anyObj(), typography: anyObj() };
  },
  { virtual: true },
);
jest.mock('@/lib/confirm', () => ({ notice: jest.fn() }), { virtual: true });

// eslint-disable-next-line import/first
import { isValidReportTarget } from '../src/app/report';

const UUID = 'd8d7a3ae-0653-4c7d-8350-9f5837cd08dd';

/** Audit #41: a deep link must not pre-select an arbitrary report target. */
describe('report screen target validation (audit #41)', () => {
  it('accepts the known target types with a UUID id', () => {
    expect(isValidReportTarget('MESSAGE', UUID)).toBe(true);
    expect(isValidReportTarget('REVIEW', UUID)).toBe(true);
    expect(isValidReportTarget('THREAD', UUID)).toBe(true);
  });

  it('rejects unknown or inherited target types', () => {
    expect(isValidReportTarget('USER', UUID)).toBe(false);
    expect(isValidReportTarget('constructor', UUID)).toBe(false);
    expect(isValidReportTarget(undefined, UUID)).toBe(false);
  });

  it('rejects non-UUID ids', () => {
    expect(isValidReportTarget('MESSAGE', 'not-a-uuid')).toBe(false);
    expect(isValidReportTarget('MESSAGE', undefined)).toBe(false);
    expect(isValidReportTarget('MESSAGE', `${UUID}&admin=1`)).toBe(false);
  });
});
