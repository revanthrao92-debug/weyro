import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { EmptyState, ErrorState, PageHeader, PressableScale, ScreenContainer, Skeleton } from '@/components/ui';
import { palette, spacing, typography } from '@/theme';
import { confirmAction, notice } from '@/lib/confirm';
import { useBlocks, useUnblock } from '@/hooks/useSafety';

/** People this user blocked. Blocked people can't message them, start chats or send them quotes. */
export default function BlockedScreen() {
  const { data, isLoading, isError, refetch } = useBlocks();
  const unblock = useUnblock();
  const items = data?.items ?? [];

  const onUnblock = async (id: string, name: string) => {
    if (!(await confirmAction(`Unblock ${name}?`, 'They will be able to message you and send you quotes again.', 'Unblock'))) return;
    try {
      await unblock.mutateAsync(id);
    } catch (e: any) {
      notice('Could not unblock', e?.message ?? 'Try again');
    }
  };

  return (
    <ScreenContainer chrome="dark" safeBottom>
      <ScrollView contentContainerStyle={styles.body}>
        <PageHeader back title="Blocked people" subtitle="They can't message you, start a chat or send you quotes." />
        {isLoading ? (
          <Skeleton height={48} />
        ) : isError && !data ? (
          <ErrorState message="Check your connection and try again." onRetry={() => void refetch()} />
        ) : items.length === 0 ? (
          <EmptyState title="Nobody blocked" message="You can block someone from the menu in a chat." />
        ) : (
          <View style={styles.list}>
            {items.map((b) => (
              <View key={b.id} style={styles.row}>
                <Text style={styles.name} numberOfLines={1}>{b.name}</Text>
                <PressableScale
                  onPress={() => void onUnblock(b.id, b.name)}
                  accessibilityRole="button"
                  accessibilityLabel={`Unblock ${b.name}`}
                  hitSlop={8}
                >
                  <Text style={styles.action}>Unblock</Text>
                </PressableScale>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl, gap: spacing.md },
  list: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: palette.border,
  },
  name: { ...typography.body, color: palette.textPrimary, flex: 1 },
  action: { ...typography.label, color: palette.accent },
});
