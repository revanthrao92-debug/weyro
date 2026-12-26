import {
  AppState,
  StyleSheet,
  Platform as RNPlatform,
} from 'react-native';
import * as Notifications from 'expo-notifications';
import { useNotifications } from '@/hooks/useNotifications';
import { useEffect, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import { Button, ScreenContainer, AppHeader, Card, ListItem, BackButton } from '@/components/ui';
import { spacing } from '@/theme';
import { notice } from '@/lib/confirm';

// Foreground presentation is registered once in app/_layout.tsx (module scope).

export default function PushTokenScreen() {
  /** Null until the phone has been read. */
  const [on, setOn] = useState<boolean | null>(null);
  const { registerPushToken, deletePushToken } = useNotifications();

  const handleRegister = async () => {
    try {
      if (RNPlatform.OS === 'web') {
        notice('Not supported', 'Web push notifications are not configured.');
        return;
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
        notice('Permission denied', 'Please enable notifications in settings.');
      }
    } catch (e: any) {
      notice('Error', e.message || 'Unable to register push token');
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
    } catch (e: any) {
      notice('Error', e.message || 'Unable to remove push token');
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
      <AppHeader left={<BackButton />} title="Notification settings" subtitle="For this phone" />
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
          onPress={on ? handleDelete : handleRegister}
        />
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: spacing.lg },
});
