import { useMemo, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View, type KeyboardTypeOptions, type TextStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PopupPage } from './PopupPage';
import { Check, ChevronDown, PenLine, Search, X } from 'lucide-react-native';
import { palette, radii, spacing, typography } from '@/theme';

export interface PickerFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** The choices. Empty: the field is a plain text box (nothing known to pick from). */
  options: string[];
  placeholder?: string;
  error?: string;
  /** Sheet title, e.g. "Choose the make". */
  title?: string;
  /** Keyboard for typing a value that isn't listed (e.g. number-pad for years). */
  keyboardType?: KeyboardTypeOptions;
  maxLength?: number;
  /** The rounded look of the request forms: white box, larger corners. */
  rounded?: boolean;
}

/**
 * Looks like a text box; tapping it opens a searchable list. Typing something that isn't listed
 * offers "Use “…”", so a rare car (or anything missing from the list) can still be entered.
 */
export function PickerField({
  label,
  value,
  onChange,
  options,
  placeholder,
  error,
  title,
  keyboardType,
  maxLength,
  rounded = false,
}: PickerFieldProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const insets = useSafeAreaInsets();

  const typed = query.trim();
  const matches = useMemo(() => {
    const q = typed.toLowerCase();
    return q ? options.filter((o) => o.toLowerCase().includes(q)) : options;
  }, [options, typed]);
  const exact = options.some((o) => o.toLowerCase() === typed.toLowerCase());

  const close = () => {
    setOpen(false);
    setQuery('');
  };
  const choose = (next: string) => {
    onChange(next);
    close();
  };

  const customRow =
    typed && !exact ? (
      <Pressable onPress={() => choose(typed)} style={styles.row} accessibilityRole="button" accessibilityLabel={`Use ${typed}`}>
        <PenLine size={18} color={palette.accent} strokeWidth={1.8} />
        <Text style={[styles.rowText, styles.custom]} numberOfLines={1}>
          Use “{typed}”
        </Text>
      </Pressable>
    ) : undefined;

  const hasError = !!error;
  return (
    <View style={styles.wrapper}>
      <Text style={styles.label} maxFontSizeMultiplier={2}>
        {label}
      </Text>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value || 'not chosen'}. Tap to choose`}
        style={[
          styles.field,
          {
            borderColor: hasError ? palette.danger : palette.border,
            backgroundColor: hasError ? palette.dangerSoftBg : palette.surfaceAlt,
          },
          rounded && styles.fieldRounded,
          rounded && !hasError && styles.fieldRoundedOk,
        ]}
      >
        <Text style={[styles.value, !value && styles.placeholder]} numberOfLines={1}>
          {value || placeholder || 'Choose'}
        </Text>
        <ChevronDown size={18} color={palette.textMuted} strokeWidth={1.8} />
      </Pressable>
      {hasError ? (
        <Text style={styles.error} maxFontSizeMultiplier={2} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}

      <PopupPage visible={open} onRequestClose={close} presentationStyle="pageSheet">
        {/* iPhone: the list does it itself, because this sheet starts below the top of the screen. */}
        <KeyboardAvoidingView
          behavior="padding"
          enabled={Platform.OS === 'android'}
          style={[styles.sheet, { paddingTop: Math.max(insets.top, spacing.md) }]}
        >
          <View style={styles.sheetHead}>
            <Text style={styles.sheetTitle}>{title ?? label}</Text>
            <Pressable onPress={close} style={styles.close} accessibilityRole="button" accessibilityLabel="Close">
              <X size={22} color={palette.textPrimary} strokeWidth={1.8} />
            </Pressable>
          </View>
          <View style={styles.search}>
            <Search size={18} color={palette.textMuted} strokeWidth={1.8} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={options.length ? 'Search or type your own' : 'Type it'}
              placeholderTextColor={palette.textMuted}
              style={styles.searchInput}
              autoFocus
              keyboardType={keyboardType}
              maxLength={maxLength}
              autoCapitalize="words"
              returnKeyType="done"
              onSubmitEditing={() => typed && choose(exact ? options.find((o) => o.toLowerCase() === typed.toLowerCase())! : typed)}
              accessibilityLabel={`Search ${label.toLowerCase()}`}
            />
          </View>
          <FlatList
            data={matches}
            keyExtractor={(item) => item}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xl }}
            // "Use …" goes under the matches (so a match is never mis-tapped), or on top when nothing matches.
            ListHeaderComponent={matches.length === 0 ? customRow : undefined}
            ListFooterComponent={matches.length > 0 ? customRow : undefined}
            renderItem={({ item }) => (
              <Pressable
                onPress={() => choose(item)}
                style={styles.row}
                accessibilityRole="button"
                accessibilityState={{ selected: item === value }}
              >
                <Text style={styles.rowText} numberOfLines={1}>
                  {item}
                </Text>
                {item === value ? <Check size={18} color={palette.accent} strokeWidth={2} /> : null}
              </Pressable>
            )}
            ListEmptyComponent={
              !typed ? <Text style={styles.empty}>Type it in the box above.</Text> : undefined
            }
          />
        </KeyboardAvoidingView>
      </PopupPage>
    </View>
  );
}

const styles = StyleSheet.create({
  // 48 to tap, without moving the X.
  close: { padding: 13, margin: -13 },
  wrapper: { marginBottom: spacing.md },
  label: { ...typography.captionMedium, color: palette.textSecondary, marginBottom: spacing.xs },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderRadius: radii.md,
    gap: spacing.sm,
  },
  fieldRounded: { minHeight: 54, paddingHorizontal: spacing.lg, borderRadius: 14, borderWidth: 1.5 },
  fieldRoundedOk: { borderColor: palette.borderStrong, backgroundColor: palette.surface },
  value: { ...typography.body, color: palette.textPrimary, flex: 1 },
  placeholder: { color: palette.textMuted },
  error: { ...typography.caption, color: palette.danger, marginTop: spacing.xs },
  sheet: { flex: 1, backgroundColor: palette.canvas, paddingHorizontal: spacing.lg },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: spacing.md },
  sheetTitle: { ...typography.section, color: palette.textPrimary },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    backgroundColor: palette.surfaceAlt,
    marginBottom: spacing.sm,
  },
  // outlineWidth: the browser's own focus ring would draw a second box inside the search field.
  searchInput: { ...typography.body, color: palette.textPrimary, flex: 1, paddingVertical: spacing.sm, outlineWidth: 0, outlineStyle: 'none' } as unknown as TextStyle,
  // Open rows separated by hairlines, like the rest of the app.
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 52,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: palette.border,
  },
  rowText: { ...typography.body, color: palette.textPrimary, flex: 1 },
  custom: { color: palette.accent },
  empty: { ...typography.caption, color: palette.textMuted, paddingVertical: spacing.lg },
});
