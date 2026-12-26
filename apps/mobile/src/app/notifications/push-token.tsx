import {
  AppState,
  StyleSheet,
  Platform as RNPlatform,
} from 'react-native';
import * as Notifications from 'expo-notifications';
import { useNotifications } from '@/hooks/useNotifications';
import { useEffect, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import { Button, ScreenContainer, Card, ListItem, PageHeader } from '@/components/ui';
import { spacing } from '@/theme';
import { notice } from '@/lib/confirm';

// Foreground presentation is registered once in app/_layout.tsx (module scope).

export default function PushTokenScreen() {
  /** Null until the phone has been read. */
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const { registerPushToken, deletePushToken } = useNotifications();

  const handleRegister = async () => {
    try {
      if (RNPlatform.OS === 'web') {
        notice('Not supported', 'Web push notifications are not configured.');
        return;
      }

      // Android 13 and later only ask for permission once a channel exists. Same id as in app.json.
      if (RNPlatform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('default', {
          name: 'Requests, quotes and bookings',
          // eslint-disable-next-line import/namespace -- exported (tsc agrees); the rule can't read this enum
          importance: Notifications.AndroidImportance.HIGH,
        });
      }
      const permission = await Notifications.requestPermissionsAsync();
      if (permission.granted) {
        const expoPushToken = await Notifications.getExpoPushTokenAsync();
        const token = expoPushToken.data;

        const deviceOs = RNPlatform.OS === 'ios' ? 'ios' : 'android';
        await registerPushToken({ token, deviceOs });
        await SecureStore.setItemAsync('weyro_push_token', token);

        setOn(true);
        notice('Notifications are on');
      } else {
        notice('Notifications are blocked', "Allow them for Weyro in your phone's settings.");
      }
    } catch {
      notice('Could not turn notifications on', 'You can still see everything under Notifications in the app. Please try again later.');
    }
  };

  const handleDelete = async () => {
    try {
      const stored = await SecureStore.getItemAsync('weyro_push_token');
      if (stored) {
        await deletePushToken(stored);
        await SecureStore.deleteItemAsync('weyro_push_token');
      }
      setOn(false);
      notice('Notifications are off', 'You can still see them in the app.');
    } catch {
      notice('Could not turn notifications off', 'Check your connection and try again.');
    }
  };

  useEffect(() => {
    const read = async () => {
      try {
        const stored = await SecureStore.getItemAsync('weyro_push_token');
        const { granted } = await Notifications.getPermissionsAsync();
        setOn(Boolean(stored) && granted);
      } catch {
        setOn(false);
      }
    };
    void read();
    // Again when they come back from the phone's own settings, where notifications can be blocked too.
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') void read();
    });
    return () => listener.remove();
  }, []);

  return (
    <ScreenContainer chrome="dark" safeBottom>
      <PageHeader back title="Notification settings" subtitle="For this phone" />
      <Card style={styles.card}>
        <ListItem
          title="Push notifications"
          subtitle={
            on === null
              ? undefined
              : on
                ? 'On. This phone tells you about requests, quotes and bookings.'
                : 'Off. Turn them on to hear about requests, quotes and bookings.'
          }
        />
      </Card>
      {on === null ? null : (
        <Button
          title={on ? 'Turn off' : 'Turn on'}
          variant="secondary"
          loading={busy}
          onPress={() => {
            setBusy(true);
            void (on ? handleDelete() : handleRegister()).finally(() => setBusy(false));
          }}
        />
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: spacing.lg },
});
