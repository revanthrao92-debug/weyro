import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { palette } from '@/theme';

// On the web the payment page runs in a pop-up; this hands the result back to the app window and closes it.
WebBrowser.maybeCompleteAuthSession();

/** Where the payment page sends the customer back to. Normally closed instantly; if opened directly, go to Bookings. */
export default function PaymentResultScreen() {
  const router = useRouter();
  useEffect(() => {
    const timer = setTimeout(() => router.replace('/(app)/bookings'), 300);
    return () => clearTimeout(timer);
  }, [router]);
  return (
    <View style={styles.wrap}>
      <ActivityIndicator color={palette.accent} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.canvas },
});
