import type { ReactNode } from 'react';
import { Modal, Platform, StatusBar, StyleSheet, type ModalProps } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { NavStrip } from './NavStrip';

/**
 * A full-page pop-up. On Android a pop-up is a window of its own, so what the root layout does for
 * the app has to be done again here: touch gestures, and Back/Home and clock icons that can be seen.
 */
export function PopupPage({ children, ...props }: ModalProps & { children: ReactNode }) {
  return (
    <Modal
      animationType="slide"
      {...props}
      // It opens with white clock and battery icons; this turns them dark again.
      onShow={Platform.OS === 'android' ? () => StatusBar.setBarStyle('dark-content') : undefined}
    >
      <GestureHandlerRootView style={styles.root}>
        {children}
        <NavStrip />
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
