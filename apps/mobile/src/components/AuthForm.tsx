import { useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { BackButton } from '@/components/ui/BackButton';
import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { displayFamily, fontFamily, fontFamilyMedium, palette, radii, spacing } from '@/theme';

/**
 * Controls for the white sign-in screens (user, 24 Dec 2026). Rounded on purpose, for these screens and
 * the request form's buttons: the rest of the app keeps the square shared controls in components/ui.
 */

/** Room for a field's label when it is scrolled to the top. */
const LABEL_ROOM = 48;

/** Small phones: less space and a smaller title, so the main button shows without scrolling. */
export const useShortScreen = () => useWindowDimensions().height < 700;

/**
 * White page that scrolls, also with the keyboard open. `back` shows the back arrow with "Weyro" centred.
 * When the keyboard opens, the field in use moves to the top, so the button under the form shows too.
 */
export function AuthScreen({ back = false, children }: { back?: boolean; children: ReactNode }) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const viewHeight = useRef(0);
  const contentHeight = useRef(0);
  const short = useShortScreen();

  const onLayout = (height: number) => {
    const keyboardOpened = height < viewHeight.current;
    viewHeight.current = height;
    if (!keyboardOpened) return;
    // Next frame: the content height for the smaller page has arrived by then.
    requestAnimationFrame(() => {
      const inner = scroll.current?.getInnerViewRef();
      if (!inner) return;
      // Missing in browsers, where the page scrolls by itself.
      TextInput.State.currentlyFocusedInput?.()?.measureLayout(inner, (_x, y) => {
        const end = contentHeight.current - viewHeight.current;
        scroll.current?.scrollTo({ y: Math.max(0, Math.min(y - LABEL_ROOM, end)) });
      });
    });
  };

  return (
    <ScreenContainer chrome="light" padded={false} safeBottom style={styles.page}>
      <ScrollView
        ref={scroll}
        onLayout={(event) => onLayout(event.nativeEvent.layout.height)}
        onContentSizeChange={(_width, height) => {
          contentHeight.current = height;
        }}
        contentContainerStyle={[styles.scroll, { paddingTop: back || short ? spacing.sm : spacing.xl }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {back ? (
          <View style={styles.topRow}>
            <BackButton />
            <Text style={styles.wordmarkSmall} maxFontSizeMultiplier={1.6}>Weyro</Text>
            <View style={styles.topRowSpacer} />
          </View>
        ) : (
          <Text style={[styles.wordmark, short && styles.wordmarkShort]} maxFontSizeMultiplier={1.6}>Weyro</Text>
        )}
        {children}
      </ScrollView>
    </ScreenContainer>
  );
}

export function AuthTitle({ title, line }: { title: string; line?: string }) {
  const short = useShortScreen();
  return (
    <>
      {/* Larger text would break long words in the middle. */}
      <Text style={[styles.title, short && styles.titleShort]} accessibilityRole="header" maxFontSizeMultiplier={1.6}>{title}</Text>
      {line ? <Text style={styles.line}>{line}</Text> : null}
    </>
  );
}

/** Main action and what comes under it: at the bottom of the page on tall phones. */
export function AuthBottom({ children }: { children: ReactNode }) {
  const short = useShortScreen();
  return <View style={[styles.bottom, short && styles.bottomShort]}>{children}</View>;
}

/** Centred "question? Link" row. */
export function AuthFooter({ text, link, onPress }: { text: string; link: string; onPress: () => void }) {
  return (
    <View style={styles.footer}>
      <Text style={styles.footerText}>{text}</Text>
      <Pressable accessibilityRole="link" accessibilityLabel={link} onPress={onPress} style={styles.linkTarget}>
        <Text style={authText.link}>{link}</Text>
      </Pressable>
    </View>
  );
}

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
  ref?: Ref<ComponentRef<typeof TextInput>>;
  label: string;
  /** Text button inside the box, such as Show or Send code. */
  action?: { label: string; accessibilityLabel?: string; onPress: () => void; disabled?: boolean };
}) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={[authText.label, styles.label]} maxFontSizeMultiplier={2}>{label}</Text>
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
          style={[styles.input, action && styles.inputWithAction, input.multiline && styles.inputMultiline]}
        />
        {action ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={action.accessibilityLabel ?? action.label}
            accessibilityState={{ disabled: !!action.disabled }}
            onPress={action.onPress}
            disabled={action.disabled}
            style={[styles.action, action.disabled && styles.disabled]}
          >
            <Text style={authText.link} maxFontSizeMultiplier={2}>{action.label}</Text>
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
  outlined = false,
  style,
}: {
  title: string;
  accessibilityLabel?: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  /** Second choice: border only, 50 high. */
  outlined?: boolean;
  style?: StyleProp<ViewStyle>;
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
      style={[styles.button, outlined && styles.buttonOutlined, disabled && styles.disabled, style]}
    >
      <Text style={[styles.buttonText, outlined && styles.buttonTextOutlined]} maxFontSizeMultiplier={2}>
        {title}
      </Text>
    </Pressable>
  );
}

/** Text shared by the sign-in screens. */
export const authText = StyleSheet.create({
  link: { fontFamily: fontFamilyMedium, fontSize: 15, lineHeight: 20, fontWeight: '600', color: palette.accent },
  label: { fontFamily: fontFamilyMedium, fontSize: 15, lineHeight: 20, fontWeight: '600', color: palette.textPrimary },
  help: { fontFamily, fontSize: 14, lineHeight: 20, color: palette.textMuted },
});

const styles = StyleSheet.create({
  page: { backgroundColor: palette.surface },
  scroll: { flexGrow: 1, paddingHorizontal: 28, paddingBottom: spacing.lg },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  topRowSpacer: { width: 44 },
  // No fontWeight on Sora text: the family already is Sora 600, and Android would swap the font.
  wordmark: {
    fontFamily: displayFamily,
    fontSize: 28,
    lineHeight: 36,
    color: palette.primaryButton,
    marginBottom: spacing.lg,
  },
  wordmarkShort: { marginBottom: spacing.xs },
  wordmarkSmall: { fontFamily: displayFamily, fontSize: 22, lineHeight: 28, color: palette.primaryButton },
  title: {
    fontFamily: displayFamily,
    fontSize: 34,
    lineHeight: 42,
    letterSpacing: -0.8,
    color: palette.textPrimary,
    marginTop: spacing.xl,
  },
  titleShort: { fontSize: 28, lineHeight: 35, marginTop: spacing.md },
  line: { fontFamily, fontSize: 17, lineHeight: 25, color: palette.textSecondary, marginTop: spacing.sm },
  bottom: { marginTop: 'auto', paddingTop: spacing.xl },
  bottomShort: { paddingTop: spacing.sm },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  footerText: { fontFamily, fontSize: 15, lineHeight: 20, color: palette.textSecondary },
  linkTarget: { minHeight: 44, justifyContent: 'center' },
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
  label: { marginBottom: spacing.sm },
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
  inputWithAction: { paddingRight: 0 }, // the button brings its own space
  inputMultiline: { minHeight: 84, paddingVertical: 14, textAlignVertical: 'top' },
  action: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.lg },
  button: {
    minHeight: 54,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: radii.pill,
    backgroundColor: palette.primaryButton,
  },
  buttonOutlined: {
    minHeight: 50,
    backgroundColor: palette.transparent,
    borderWidth: 1.5,
    borderColor: palette.borderStrong,
  },
  disabled: { opacity: 0.45 },
  buttonText: {
    fontFamily: fontFamilyMedium,
    fontSize: 17,
    lineHeight: 24,
    fontWeight: '700',
    textAlign: 'center',
    color: palette.onPrimaryButton,
  },
  buttonTextOutlined: { fontSize: 15, lineHeight: 20, fontWeight: '600', color: palette.textPrimary },
});
