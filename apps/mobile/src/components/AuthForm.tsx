import { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { displayFamily, fontFamily, fontFamilyMedium, palette, radii, spacing } from '@/theme';

/**
 * Controls for the white sign-in screens (user, 24 Dec 2026). Rounded on purpose, for these screens
 * only: the rest of the app keeps the square shared controls in components/ui.
 */

export function AuthTabs<K extends string>({
  tabs,
  selected,
  onSelect,
}: {
  tabs: { key: K; label: string; accessibilityLabel?: string }[];
  selected: K;
  onSelect: (key: K) => void;
}) {
  return (
    <View style={styles.tabs} accessibilityRole="tablist">
      {tabs.map(({ key, label, accessibilityLabel }) => (
        <Pressable
          key={key}
          accessibilityRole="tab"
          accessibilityState={{ selected: key === selected }}
          accessibilityLabel={accessibilityLabel ?? label}
          onPress={() => onSelect(key)}
          style={[styles.tab, key === selected && styles.tabSelected]}
        >
          <Text
            style={[styles.tabText, key === selected && styles.tabTextSelected]}
            maxFontSizeMultiplier={2}
          >
            {label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

export function AuthPill({
  label,
  selected,
  onPress,
  accessibilityLabel = label,
  style,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={[styles.pill, selected && styles.pillSelected, style]}
    >
      <Text style={styles.pillText} maxFontSizeMultiplier={2}>{label}</Text>
    </Pressable>
  );
}

export function AuthField({
  label,
  action,
  onFocus,
  onBlur,
  ...input
}: Omit<TextInputProps, 'style'> & {
  label: string;
  /** Text button inside the box, such as Show or Send code. */
  action?: { label: string; accessibilityLabel: string; onPress: () => void };
}) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={styles.label} maxFontSizeMultiplier={2}>{label}</Text>
      <View style={[styles.box, focused && styles.boxFocused]}>
        <TextInput
          accessibilityLabel={label}
          placeholderTextColor={palette.textMuted}
          {...input}
          onFocus={(event) => {
            setFocused(true);
            onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            onBlur?.(event);
          }}
          style={styles.input}
        />
        {action ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={action.accessibilityLabel}
            onPress={action.onPress}
            style={styles.action}
          >
            <Text style={styles.link} maxFontSizeMultiplier={2}>{action.label}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function AuthButton({
  title,
  accessibilityLabel = title,
  onPress,
  disabled = false,
  busy = false,
}: {
  title: string;
  accessibilityLabel?: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, busy }}
      onPress={onPress}
      disabled={disabled}
      // Not a style function: NativeWind drops those on phones and the button would lose its look.
      className="active:opacity-80"
      style={[styles.button, disabled && styles.buttonDisabled]}
    >
      <Text style={styles.buttonText} maxFontSizeMultiplier={2}>{title}</Text>
    </Pressable>
  );
}

/** Text shared by the sign-in screens. */
export const authText = StyleSheet.create({
  // No fontWeight: the family already is Sora 600, and Android would swap the font for another weight.
  title: {
    fontFamily: displayFamily,
    fontSize: 34,
    lineHeight: 42,
    letterSpacing: -0.8,
    color: palette.textPrimary,
  },
  line: { fontFamily, fontSize: 17, lineHeight: 25, color: palette.textSecondary, marginTop: spacing.sm },
  link: { fontFamily: fontFamilyMedium, fontSize: 15, lineHeight: 20, fontWeight: '600', color: palette.accent },
});

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: palette.border },
  tab: {
    flex: 1,
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 4,
    borderBottomColor: palette.transparent,
    marginBottom: -1, // the underline sits on the line under all tabs
  },
  tabSelected: { borderBottomColor: palette.primaryButton },
  tabText: { fontFamily: fontFamilyMedium, fontSize: 17, lineHeight: 24, fontWeight: '700', color: palette.textMuted },
  tabTextSelected: { color: palette.textPrimary },
  pill: {
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 2,
    borderColor: palette.borderStrong,
  },
  pillSelected: { borderColor: palette.primaryButton, backgroundColor: palette.accentSoftBg },
  pillText: {
    fontFamily: fontFamilyMedium,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
    textAlign: 'center',
    color: palette.textPrimary,
  },
  field: { marginTop: spacing.lg },
  label: {
    fontFamily: fontFamilyMedium,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
    color: palette.textPrimary,
    marginBottom: spacing.sm,
  },
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: palette.borderStrong,
  },
  boxFocused: { borderColor: palette.accent },
  input: {
    flex: 1,
    minWidth: 0, // on narrow screens the text gives way, not the button beside it
    alignSelf: 'stretch',
    fontFamily,
    fontSize: 16,
    color: palette.textPrimary,
    paddingHorizontal: spacing.lg,
    paddingVertical: 0,
  },
  action: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.lg },
  link: authText.link,
  button: {
    minHeight: 54,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: radii.pill,
    backgroundColor: palette.primaryButton,
  },
  buttonDisabled: { opacity: 0.45 },
  buttonText: {
    fontFamily: fontFamilyMedium,
    fontSize: 17,
    lineHeight: 24,
    fontWeight: '700',
    textAlign: 'center',
    color: palette.onPrimaryButton,
  },
});
