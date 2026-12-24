import { Pressable, StyleSheet, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { palette, typography } from '@/theme';

/** Under the dashboard's "until approval" notice: opens the documents screen while there is something to send. */
export function SendDocumentsLink({ status }: { status: string }) {
  const router = useRouter();
  if (status !== 'PENDING' && status !== 'REJECTED') return null;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel="Send your documents"
      onPress={() => router.push('/verification')}
      style={styles.hit}
    >
      <Text style={styles.text}>Send your documents</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hit: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  text: { ...typography.captionMedium, color: palette.accent },
});
