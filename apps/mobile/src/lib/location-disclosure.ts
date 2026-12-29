import { Alert, Platform } from 'react-native';
import * as Location from 'expo-location';

/**
 * Google Play "prominent disclosure": an in-app explanation must come right BEFORE every system
 * location prompt, saying what is collected, why, and (for background) that it continues when
 * the app is closed. Every location permission request in the app goes through here.
 * Nothing is shown when permission is already granted, or when the system won't ask again.
 */

export const LOCATION_PURPOSE = {
  findNearby:
    'Weyro uses your location to find garages, parts dealers and tow trucks near you, and to fill in where you need help. Your location is only used while you are using the app.',
  jobTracking:
    'Weyro uses your location to show the customer where you are while you travel to them or tow their car.',
  businessAddress:
    'Weyro uses your location to place your business on the map, so nearby customers can find you. Your location is only used while you are using the app.',
} as const;

export const BACKGROUND_DISCLOSURE =
  'While you are on the way to a job or towing a car, Weyro collects your location to show the customer where you are on the map, even when the app is closed or not in use. Sharing stops when you start the work (or deliver the towed car), and customers are never tracked in the background.' +
  (Platform.OS === 'ios'
    ? '\n\nOn the next screen, choose "Allow While Using App", then "Change to Always Allow" when asked.'
    : '\n\nOn the next screen, choose "Allow all the time".');

function disclose(title: string, message: string): Promise<boolean> {
  if (Platform.OS === 'web') {
    return Promise.resolve(globalThis.confirm?.(`${title}\n\n${message}`) ?? false);
  }
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Continue', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/** Foreground ("while using the app") location, with the explanation first. */
export async function requestForegroundLocation(
  purpose: string,
): Promise<Location.LocationPermissionResponse> {
  const current = await Location.getForegroundPermissionsAsync();
  if (current.granted || !current.canAskAgain) return current;
  if (!(await disclose('Use your location?', purpose))) return current;
  return Location.requestForegroundPermissionsAsync();
}

/** Background location for a provider's active job. Foreground must already be granted. */
export async function requestBackgroundLocation(): Promise<Location.LocationPermissionResponse> {
  const current = await Location.getBackgroundPermissionsAsync();
  if (current.granted || !current.canAskAgain) return current;
  if (!(await disclose('Share your location during jobs?', BACKGROUND_DISCLOSURE))) return current;
  return Location.requestBackgroundPermissionsAsync();
}

/** Where the phone is now. Fails after 20 seconds: some phones never answer when they can't get a fix. */
export async function currentPosition(accuracy = Location.Accuracy.Balanced): Promise<Location.LocationObject> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Location.getCurrentPositionAsync({ accuracy }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Location timed out')), 20_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
