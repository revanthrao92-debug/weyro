import { plural } from '@/utils/format';
import { useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { MessageCircle, Search } from 'lucide-react-native';
import {
  ScreenContainer,
  Avatar,
  BackButton,
  PressableScale,
  EmptyState,
  Skeleton,
  Button,
  ErrorState,
} from '@/components/ui';
import {
  palette,
  spacing,
  typography,
  displayFamily,
} from '@/theme';
import { type ChatThread } from '@/hooks/useChatThreads';
import { usePagedList } from '@/hooks/usePagedList';
import { useAuth } from '@/hooks/useAuth';
import { useRefreshControl } from '@/hooks/useRefreshControl';

const timeLabel = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    : '—';

export default function MessagesScreen({ pushed = false }: { pushed?: boolean } = {}) {
  const router = useRouter();
  const { role } = useAuth();
  const [query, setQuery] = useState('');
  // Every conversation, page by page (the API sends 20 at a time); refreshed every 30 s like before.
  const {
    items: allThreads,
    isLoading,
    isError,
    refetch,
    loadMore,
    isLoadingMore,
  } = usePagedList<ChatThread>(['chatThreads'], '/chat/threads', undefined, { refetchInterval: 30_000 });
  const refreshControl = useRefreshControl(refetch);

  const threads = allThreads.filter((t) => {
    if (!query.trim()) return true;
    const who = t.customer?.firstName ?? '';
    return (
      who.toLowerCase().includes(query.toLowerCase()) ||
      (t.lastMessage ?? '').toLowerCase().includes(query.toLowerCase())
    );
  });
  const unread = allThreads.reduce((sum, t) => sum + (t.unreadCount ?? 0), 0);

  return (
    <ScreenContainer chrome="dark" safeBottom>
      <FlatList
        refreshControl={refreshControl}
        data={isLoading ? [] : threads}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        ListFooterComponent={isLoadingMore ? <ActivityIndicator color={palette.textMuted} style={{ marginVertical: 16 }} /> : undefined}
        ListHeaderComponent={
          <View>
            {pushed ? (
              <View style={styles.backRow}>
                <BackButton />
              </View>
            ) : null}
            <Text style={styles.eyebrow}>Inbox</Text>
            <Text style={styles.title}>Messages</Text>
            <Text style={styles.summary}>
              {allThreads.length === 0
                ? 'No conversations yet'
                : `${plural(allThreads.length, 'conversation')}, ${unread} unread`}
            </Text>

            <View style={styles.search}>
              <Search size={15} color={palette.textMuted} strokeWidth={2} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Search"
                placeholderTextColor={palette.textMuted}
                style={styles.searchInput}
                accessibilityLabel="Search conversations"
              />
            </View>

            {isLoading ? (
              <View>
                {[0, 1, 2].map((i) => (
                  <View key={i} style={[styles.row, i > 0 && styles.divider]}>
                    <Skeleton width={40} height={40} radius={20} />
                    <View style={styles.rowText}>
                      <Skeleton width="45%" height={14} />
                      <Skeleton width="75%" height={10} style={{ marginTop: 6 }} />
                    </View>
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          isLoading ? undefined : isError ? (
            <ErrorState message="Check your connection and try again." onRetry={() => void refetch()} />
          ) : (
            <View style={styles.empty}>
              <EmptyState
                icon={<MessageCircle size={26} color={palette.textMuted} strokeWidth={1.7} />}
                title={query ? 'No matching conversations' : 'No conversations yet'}
                message={
                  query
                    ? 'Try a different name or message.'
                    : role === 'PROVIDER' || role === 'BOTH'
                      ? 'Chats open automatically when a customer accepts your quote.'
                      : 'Chats open automatically when you accept a quote.'
                }
                action={
                  query ? undefined : role === 'PROVIDER' || role === 'BOTH' ? (
                    <Button
                      title="Browse requests"
                      onPress={() => router.push('/opportunities')}
                    />
                  ) : (
                    <Button
                      title="Post a request"
                      onPress={() => router.push('/requests/create')}
                    />
                  )
                }
              />
            </View>
          )
        }
        renderItem={({ item, index }) => {
          const name =
            role === 'PROVIDER'
              ? item.customer?.firstName ?? 'Customer'
              : item.provider?.businessName ?? 'Conversation';
          return (
          <PressableScale
            onPress={() => router.push(`/messages/${item.id}`)}
            accessibilityRole="button"
            accessibilityLabel={`Open conversation with ${name}`}
            scaleTo={0.99}
            style={[styles.row, index > 0 && styles.divider]}
          >
            <Avatar name={name} size={40} />
            <View style={styles.rowText}>
              {item.request?.title ? (
                <Text style={styles.context} numberOfLines={1}>
                  {item.request.title}
                </Text>
              ) : null}
              <Text style={styles.name} numberOfLines={1}>
                {name}
              </Text>
              <Text style={styles.preview} numberOfLines={1}>
                {item.lastMessage ?? 'No messages yet'}
              </Text>
            </View>
            <View style={styles.meta}>
              <Text style={styles.time}>{timeLabel(item.lastMessageAt ?? undefined)}</Text>
              {item.unreadCount > 0 ? (
                <Text style={styles.unread}>{item.unreadCount}</Text>
              ) : null}
            </View>
          </PressableScale>
          );
        }}
      />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  backRow: { marginBottom: spacing.sm },
  body: { paddingHorizontal: spacing.lg, paddingTop: spacing.lg, paddingBottom: 104 },
  eyebrow: { ...typography.label, color: palette.textMuted },
  title: {
    fontFamily: displayFamily,
    fontSize: 32,
    lineHeight: 36,
    letterSpacing: -0.6,
    color: palette.textPrimary,
    marginTop: spacing.xs,
  },
  summary: {
    fontSize: 12,
    color: palette.textMuted,
    marginTop: spacing.xs,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    height: 44,
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: palette.border,
  },
  searchInput: {
    flex: 1,
    minHeight: 44,
    ...typography.caption,
    color: palette.textPrimary,
    paddingVertical: 0,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
    minHeight: 64,
  },
  divider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.border,
  },
  rowText: { flex: 1 },
  context: {
    fontSize: 12,
    color: palette.textMuted,
    marginBottom: 2,
  },
  name: { ...typography.bodyMedium, color: palette.textPrimary },
  preview: { ...typography.caption, color: palette.textSecondary, marginTop: 2 },
  meta: { alignItems: 'flex-end', gap: 4 },
  time: { fontSize: 12, color: palette.textMuted },
  unread: {
    fontSize: 12,
    color: palette.onAccent,
    backgroundColor: palette.accent,
    minWidth: 18,
    textAlign: 'center',
    borderRadius: 9,
    overflow: 'hidden',
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  empty: { marginTop: spacing.lg },
});
