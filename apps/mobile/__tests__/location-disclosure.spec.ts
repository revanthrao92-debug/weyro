/* global jest, describe, it, expect, beforeEach */
import { Alert } from 'react-native';
import * as Location from 'expo-location';
import {
  BACKGROUND_DISCLOSURE,
  LOCATION_PURPOSE,
  currentPosition,
  requestBackgroundLocation,
  requestForegroundLocation,
} from '../src/lib/location-disclosure';

jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  getCurrentPositionAsync: jest.fn(),
  getForegroundPermissionsAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(),
  getBackgroundPermissionsAsync: jest.fn(),
  requestBackgroundPermissionsAsync: jest.fn(),
}));

const loc = Location as unknown as Record<string, jest.Mock>;
const notAsked = { granted: false, canAskAgain: true, status: 'undetermined' };
const granted = { granted: true, canAskAgain: true, status: 'granted' };
/** Simulate the user's tap on the explanation dialog. */
const answer = (button: 'Continue' | 'Not now') =>
  jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    buttons?.find((b) => b.text === button)?.onPress?.();
  });

describe('location prominent disclosure (Google Play)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows the explanation BEFORE the system prompt, then asks', async () => {
    loc.getForegroundPermissionsAsync.mockResolvedValue(notAsked);
    loc.requestForegroundPermissionsAsync.mockResolvedValue(granted);
    const alert = answer('Continue');
    await expect(requestForegroundLocation(LOCATION_PURPOSE.findNearby)).resolves.toEqual(granted);
    expect(alert).toHaveBeenCalledWith('Use your location?', LOCATION_PURPOSE.findNearby, expect.any(Array), expect.anything());
    expect(alert.mock.invocationCallOrder[0]).toBeLessThan(loc.requestForegroundPermissionsAsync.mock.invocationCallOrder[0]);
  });

  it('never shows the system prompt when the user taps "Not now"', async () => {
    loc.getForegroundPermissionsAsync.mockResolvedValue(notAsked);
    answer('Not now');
    const result = await requestForegroundLocation(LOCATION_PURPOSE.findNearby);
    expect(result.granted).toBe(false);
    expect(loc.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  });

  it('shows nothing when permission is already granted or the system will not ask again', async () => {
    const alert = answer('Continue');
    loc.getForegroundPermissionsAsync.mockResolvedValueOnce(granted);
    await requestForegroundLocation(LOCATION_PURPOSE.findNearby);
    loc.getForegroundPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: false, status: 'denied' });
    await requestForegroundLocation(LOCATION_PURPOSE.findNearby);
    expect(alert).not.toHaveBeenCalled();
    expect(loc.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  });

  it('background: says it continues when the app is closed, then asks', async () => {
    loc.getBackgroundPermissionsAsync.mockResolvedValue(notAsked);
    loc.requestBackgroundPermissionsAsync.mockResolvedValue(granted);
    const alert = answer('Continue');
    await requestBackgroundLocation();
    expect(alert).toHaveBeenCalledWith('Share your location during jobs?', BACKGROUND_DISCLOSURE, expect.any(Array), expect.anything());
    expect(BACKGROUND_DISCLOSURE).toMatch(/even when the app is closed or not in use/);
    expect(loc.requestBackgroundPermissionsAsync).toHaveBeenCalled();
  });
});

describe('currentPosition', () => {
  const position = { coords: { latitude: 17.4, longitude: 78.4 } };

  it('gives the position when the phone finds it', async () => {
    loc.getCurrentPositionAsync.mockResolvedValue(position);
    await expect(currentPosition()).resolves.toBe(position);
  });

  it('gives up when the phone never answers', async () => {
    jest.useFakeTimers();
    loc.getCurrentPositionAsync.mockReturnValue(new Promise(() => {}));
    const result = expect(currentPosition()).rejects.toThrow();
    jest.advanceTimersByTime(20_000);
    await result;
    jest.useRealTimers();
  });
});
