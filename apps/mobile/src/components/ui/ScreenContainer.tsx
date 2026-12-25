import { KeyboardAvoidingView, StyleSheet, View, ViewStyle } from 'react-native';
import { createContext, type ReactNode } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { palette, spacing } from '@/theme';

export interface ScreenContainerProps {
  children: ReactNode;
  /** Apply horizontal screen padding. Default true. */
  padded?: boolean;
  /** Add the bottom safe-area inset. Only for screens without a tab bar: the bar already has it. */
  safeBottom?: boolean;
  /**
   * Color of the top safe-area strip behind the status bar.
   * Must match the screen header so the chrome reads as one unbroken bar:
   *  - 'dark'  navy chrome (dark AppHeader, Home hero)
   *  - 'light' white chrome (light AppHeader)
   *  - 'none'  canvas color (screens with no edge-to-edge header)
   */
  chrome?: 'dark' | 'light' | 'none';
  style?: ViewStyle | ViewStyle[];
}

/**
 * The one screen-level container. Two layers:
 * Outer layer paints the status-bar strip with the header chrome color so the
 * dark/light bar extends edge-to-edge behind the clock. Inner layer is the
 * light content canvas and carries the standard horizontal padding
 * (headers compensate with negative margins to stay full-bleed).
 * It also ends above the keyboard, on both systems: Android draws edge to edge, so the window no
 * longer shrinks by itself. Screens need no KeyboardAvoidingView of their own.
 */
/** Whether the page adds side padding (AppHeader stretches past it only then). */
export const ScreenPaddedContext = createContext(true);

export function ScreenContainer({
  children,
  padded = true,
  safeBottom = false,
  chrome = 'none',
  style,
}: ScreenContainerProps) {
  const insets = useSafeAreaInsets();
  const chromeColor =
    chrome === 'dark' ? palette.header : chrome === 'light' ? palette.surface : palette.canvas;
  return (
    <KeyboardAvoidingView
      behavior="padding"
      // The bottom inset below is already empty space, so the keyboard may cover it.
      keyboardVerticalOffset={safeBottom ? -insets.bottom : 0}
      style={[styles.root, { backgroundColor: chromeColor, paddingTop: insets.top }]}
      accessibilityRole="none"
    >
      <View
        style={[
          styles.canvas,
          padded && styles.padded,
          safeBottom && { paddingBottom: insets.bottom },
          style,
        ]}
      >
        <ScreenPaddedContext.Provider value={padded}>{children}</ScreenPaddedContext.Provider>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  cardBase: { width: '100%' },
  rule: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.border,
    paddingVertical: spacing.lg,
  },
  // Open: a block between hairlines, no box.
  panel: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
    paddingVertical: spacing.lg,
  },
  // The one live block: an accent edge on the left, no box.
  rail: {
    borderLeftWidth: 2,
    borderLeftColor: palette.accent,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
  },
  root: {
    flex: 1,
  },
  canvas: {
    flex: 1,
    backgroundColor: palette.canvas,
  },
  padded: {
    paddingHorizontal: spacing.lg,
  },
});

export default ScreenContainer;

export type CardVariant = 'rule' | 'panel' | 'rail';

export interface CardProps {
  children: ReactNode;
  style?: ViewStyle | ViewStyle[];
  /**
   * `rule` (default) — quiet work-order section separated by a hairline.
   * `panel` — a contained surface for an object that needs its own field
   * (chart, toggle, media).
   * `rail` — a surface with an accent edge, for the one live/primary block.
   */
  variant?: CardVariant;
}

/**
 * Work-order sheet surface. Most content is separated by rules, not boxed;
 * panels are reserved for objects that genuinely sit above the page.
 */
export function Card({ children, style, variant = 'rule' }: CardProps) {
  return (
    <View style={[styles.cardBase, styles[variant], style]}>
      {children}
    </View>
  );
}
