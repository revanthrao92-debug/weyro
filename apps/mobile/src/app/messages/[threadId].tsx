import { useEffect, useRef, useState } from 'react';
import { haptics } from '@/lib/haptics';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
  Alert,
  Pressable,
} from 'react-native';
import { useLocalSearchParams, useIsFocused, useRouter } from 'expo-router';
import { Ellipsis, Send } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ScreenContainer,
  BackButton,
  PressableScale,
  Skeleton,
  EmptyState,
  ErrorState,
} from '@/components/ui';
import {
  palette,
  spacing,
  radii,
  typography,
} from '@/theme';
import { useAuth } from '@/hooks/useAuth';
import {
  useChatMessages,
  useChatThreads,
  useMarkThreadRead,
  useSendChatMessage,
  type ChatMessage,
} from '@/hooks/useChatThreads';
import { confirmAction, notice } from '@/lib/confirm';
import { useBlockFromThread } from '@/hooks/useSafety';

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function MessagesThreadScreen() {
  const { threadId } = useLocalSearchParams<{ threadId: string }>();
  const insets = useSafeAreaInsets();
  const { role } = useAuth();
  const id = threadId ?? '';

  const { data: threadsData } = useChatThreads();
  const { data, isLoading, isError, refetch } = useChatMessages(id, useIsFocused());
  const sendMessage = useSendChatMessage(id);
  const markRead = useMarkThreadRead(id);

  const router = useRouter();
  const block = useBlockFromThread();
  const [text, setText] = useState('');
  const listRef = useRef<FlatList<ChatMessage>>(null);
  const markedCount = useRef(0);

  const thread = (threadsData?.items ?? []).find((t) => t.id === id);
  const title =
    role === 'PROVIDER'
      ? thread?.customer?.firstName ?? 'Customer'
      : thread?.provider?.businessName ?? 'Conversation';
  const context = thread?.request?.title ?? 'Conversation';

  const messages = data?.items ?? [];

  // Re-mark whenever polling brings in new messages from the other party.
  useEffect(() => {
    if (!id || messages.length <= markedCount.current) return;
    markedCount.current = messages.length;
    const myRole = role === 'PROVIDER' ? 'PROVIDER' : 'CUSTOMER';
    if (messages.some((m) => !m.readAt && m.senderRole !== myRole)) {
      markRead.mutate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, messages.length]);

  // Store rule (Apple 1.2): report and block are one tap away in every conversation.
  const openMenu = () => {
    Alert.alert(title, undefined, [
      { text: `Report ${title}`, onPress: () => router.push({ pathname: '/report', params: { targetType: 'THREAD', targetId: id } }) },
      { text: `Block ${title}`, style: 'destructive', onPress: () => void blockOther() },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };
  const blockOther = async () => {
    const ok = await confirmAction(
      `Block ${title}?`,
      "They won't be able to message you or send you quotes, and this chat will be hidden. You can unblock them from Profile, Blocked people.",
      'Block',
    );
    if (!ok) return;
    try {
      await block.mutateAsync(id);
      router.back();
    } catch (e: any) {
      notice('Could not block', e?.message ?? 'Try again');
    }
  };
  const reportMessage = (messageId: string) => {
    Alert.alert('Report this message?', 'The Weyro team will review it within 24 hours.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Report', onPress: () => router.push({ pathname: '/report', params: { targetType: 'MESSAGE', targetId: messageId } }) },
    ]);
  };

  const submit = async () => {
    const content = text.trim();
    if (!content || sendMessage.isPending) return;
    setText('');
    try {
      haptics.tap();
      await sendMessage.mutateAsync(content);
    } catch (e: any) {
      setText(content);
      notice('Message not sent', e?.message ?? 'Try again');
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.root}
    >
      <ScreenContainer chrome="dark" padded={false} safeBottom>
        <View style={styles.topBar}>
          <BackButton />
          <View style={styles.topText}>
            <Text style={styles.topLabel}>{context}</Text>
            <Text style={styles.topTitle} numberOfLines={1}>
              {title}
            </Text>
          </View>
          <PressableScale
            onPress={openMenu}
            accessibilityRole="button"
            accessibilityLabel={`Report or block ${title}`}
            hitSlop={10}
            scaleTo={0.9}
          >
            <Ellipsis size={22} color={palette.textSecondary} strokeWidth={1.8} />
          </PressableScale>
        </View>

        {isLoading ? (
          <View style={styles.body}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} width={i % 2 ? '55%' : '70%'} height={40} style={{ marginTop: 12 }} />
            ))}
          </View>
        ) : isError && !data ? (
          <ErrorState message="Check your connection and try again." onRetry={() => void refetch()} />
        ) : (
          <FlatList
            ref={listRef}
            data={messages}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.list}
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: false })}
            ListEmptyComponent={
              <EmptyState
                title="No messages yet"
                message="Send the first message to start the conversation."
              />
            }
            renderItem={({ item }) => {
              const mine =
                (role === 'PROVIDER' && item.senderRole === 'PROVIDER') ||
                (role !== 'PROVIDER' && item.senderRole === 'CUSTOMER');
              return (
                <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
                  <Pressable
                    onLongPress={mine ? undefined : () => reportMessage(item.id)}
                    accessibilityHint={mine ? undefined : 'Press and hold to report this message'}
                    style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleTheirs]}
                  >
                    <Text style={styles.messageText}>{item.content}</Text>
                    <Text style={styles.time}>{time(item.createdAt)}</Text>
                  </Pressable>
                </View>
              );
            }}
          />
        )}
      </ScreenContainer>

      <View
        style={[styles.composer, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}
      >
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="Message"
          placeholderTextColor={palette.textMuted}
          style={styles.input}
          multiline
          accessibilityLabel="Message"
        />
        <PressableScale
          onPress={() => void submit()}
          disabled={!text.trim() || sendMessage.isPending}
          accessibilityRole="button"
          accessibilityLabel="Send message"
          scaleTo={0.92}
          style={[styles.send, (!text.trim() || sendMessage.isPending) && styles.sendDisabled]}
        >
          <Send size={18} color={palette.onPrimaryButton} strokeWidth={2} />
        </PressableScale>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.canvas },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: palette.border,
  },
  topText: { flex: 1 },
  topLabel: { ...typography.label, color: palette.textMuted },
  topTitle: { ...typography.bodyMedium, color: palette.textPrimary, marginTop: 1 },
  spacer: { width: 0 },
  body: { paddingHorizontal: spacing.lg },
  list: { paddingHorizontal: spacing.lg, paddingVertical: spacing.lg },
  row: { flexDirection: 'row', marginBottom: spacing.sm },
  rowMine: { justifyContent: 'flex-end' },
  rowTheirs: { justifyContent: 'flex-start' },
  bubble: {
    maxWidth: '80%',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  bubbleMine: {
    backgroundColor: palette.surfaceAlt,
    borderColor: palette.borderStrong,
  },
  bubbleTheirs: {
    backgroundColor: palette.surface,
    borderColor: palette.border,
  },
  messageText: { ...typography.body, color: palette.textPrimary },
  time: {
    fontSize: 12,
    color: palette.textMuted,
    marginTop: 4,
    alignSelf: 'flex-end',
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.border,
    backgroundColor: palette.canvas,
  },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 120,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
    backgroundColor: palette.surface,
    ...typography.body,
    color: palette.textPrimary,
  },
  send: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: palette.primaryButton,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendDisabled: { opacity: 0.4 },
});
