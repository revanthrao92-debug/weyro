import { ReactElement, useEffect } from 'react';
import { Platform, StyleSheet, View, useWindowDimensions, type ColorValue } from 'react-native';
import { Tabs, useRouter } from 'expo-router';
import {
  Activity,
  Bell,
  Briefcase,
  CalendarDays,
  ClipboardList,
  Gauge,
  House,
  Landmark,
  LayoutDashboard,
  MessageCircle,
  Tag,
  Package,
  Radar,
  ShoppingBag,
  User,
  Wallet,
  Wrench,
  type LucideIcon,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@/hooks/useAuth';
import { useChatUnreadCount } from '@/hooks/useNotifications';
import { takeDocumentsPrompt } from '@/lib/documents-prompt';
import { FEATURES } from '@/config/features';
import { palette, fontFamilyMedium } from '@/theme';

/**
 * Premium line icons for the tab bar (lucide — already a dependency via
 * RNR; cross-platform via react-native-svg). Thin 1.75 strokes for a
 * refined look; color comes from the navigator's active/inactive tints.
 */
const tabIcon = (IconCmp: LucideIcon) => {
  function TabIcon({ color, size }: { color: ColorValue; size: number }) {
    return <IconCmp color={color as string} size={size} strokeWidth={1.75} />;
  }
  return TabIcon;
};

/** Messages tab: an orange dot while a chat is unread (no number: house rule, no badges). */
function MessagesIcon({ focused, color, size }: { focused: boolean; color: ColorValue; size: number }) {
  const unread = useChatUnreadCount().data?.unreadCount ?? 0;
  return (
    // The tab bar draws this twice (focused and not); only one copy speaks, or it's read out twice.
    <View accessibilityLabel={unread > 0 && !focused ? `${unread} unread` : undefined}>
      <MessageCircle color={color as string} size={size} strokeWidth={1.75} />
      {unread > 0 ? <View style={styles.unreadDot} /> : null}
    </View>
  );
}

/**
 * Every route in the (app) group must be declared: a Tabs.Screen with a title
 * shows the tab; with `href: null` it keeps the route but hides it (JS tabs
 * auto-register every file in the group otherwise).
 *
 * Screens are collected into a flat ARRAY on purpose: expo-router only
 * traverses Screen elements and plain arrays — `React.Children` does NOT
 * descend into fragments, so wrapping the branches in <>...</> made the
 * router drop every declaration with a console warning (losing titles and
 * href hiding entirely).
 */
export default function AppLayout() {
  const { role, providerProfile } = useAuth();
  const router = useRouter();

  // A provider who just signed up sees the documents screen once, on top of the dashboard.
  useEffect(() => {
    if (takeDocumentsPrompt()) router.push('/verification?new=1');
  }, [router]);

  const isDriver = providerProfile?.providerType === 'DRIVER';
  const isDealer = providerProfile?.providerType === 'PARTS_DEALER';
  const isMechanic = ['MECHANIC', 'GARAGE', 'AUTHORIZED_CENTER', 'DETAILING_STUDIO'].includes(
    providerProfile?.providerType ?? '',
  );
  const isAssist = ['TOWING', 'ROADSIDE'].includes(
    providerProfile?.providerType ?? '',
  );
  const insets = useSafeAreaInsets();
  // Android labels grow with the phone's text size, up to 1.4x here; iPhone labels never grow.
  const { fontScale } = useWindowDimensions();
  const labelScale = Platform.OS === 'ios' ? 1 : Math.min(1, 1.4 / fontScale);

  const hiddenDriverScreens = [
    <Tabs.Screen key="driver-jobs" name="driver-jobs" options={{ href: null }} />,
    <Tabs.Screen key="driver-earnings" name="driver-earnings" options={{ href: null }} />,
  ];

  const screens: ReactElement[] = isDealer
    ? [
        <Tabs.Screen key="index" name="index" options={{ title: 'Dashboard', tabBarIcon: tabIcon(LayoutDashboard) }} />,
        <Tabs.Screen key="opportunities" name="opportunities" options={{ title: 'Requests', tabBarIcon: tabIcon(Radar) }} />,
        <Tabs.Screen key="orders" name="orders" options={{ title: 'Orders', tabBarIcon: tabIcon(Package) }} />,
        <Tabs.Screen key="my-listings" name="my-listings" options={{ title: 'Listings', tabBarIcon: tabIcon(Tag) }} />,
        <Tabs.Screen key="profile" name="profile" options={{ title: 'Profile', tabBarIcon: tabIcon(User) }} />,
        <Tabs.Screen key="messages" name="messages" options={{ href: null }} />,
        <Tabs.Screen key="notifications" name="notifications" options={{ href: null }} />,
        <Tabs.Screen key="bookings" name="bookings" options={{ href: null }} />,
        <Tabs.Screen key="shop" name="shop" options={{ href: null }} />,
        <Tabs.Screen key="providers" name="providers" options={{ href: null }} />,
        <Tabs.Screen key="escrow" name="escrow" options={{ href: null }} />,
        <Tabs.Screen key="activity" name="activity" options={{ href: null }} />,
        <Tabs.Screen key="driver-jobs" name="driver-jobs" options={{ href: null }} />,
        <Tabs.Screen key="driver-earnings" name="driver-earnings" options={{ href: null }} />,
        <Tabs.Screen key="jobs" name="jobs" options={{ href: null }} />,
        <Tabs.Screen key="quotes" name="quotes" options={{ href: null }} />,
        <Tabs.Screen key="operations" name="operations" options={{ href: null }} />,
      ]
    : isMechanic || isAssist
    ? [
        <Tabs.Screen key="index" name="index" options={{ title: 'Dashboard', tabBarIcon: tabIcon(LayoutDashboard) }} />,
        <Tabs.Screen key="opportunities" name="opportunities" options={{ title: 'Requests', tabBarIcon: tabIcon(Radar) }} />,
        <Tabs.Screen key="jobs" name="jobs" options={{ title: 'Jobs', tabBarIcon: tabIcon(Briefcase) }} />,
        <Tabs.Screen key="quotes" name="quotes" options={{ title: 'Quotes', tabBarIcon: tabIcon(Wallet) }} />,
        <Tabs.Screen key="profile" name="profile" options={{ title: 'Profile', tabBarIcon: tabIcon(User) }} />,
        <Tabs.Screen key="messages" name="messages" options={{ href: null }} />,
        <Tabs.Screen key="notifications" name="notifications" options={{ href: null }} />,
        <Tabs.Screen key="bookings" name="bookings" options={{ href: null }} />,
        <Tabs.Screen key="shop" name="shop" options={{ href: null }} />,
        <Tabs.Screen key="providers" name="providers" options={{ href: null }} />,
        <Tabs.Screen key="escrow" name="escrow" options={{ href: null }} />,
        <Tabs.Screen key="activity" name="activity" options={{ href: null }} />,
        <Tabs.Screen key="orders" name="orders" options={{ href: null }} />,
        <Tabs.Screen key="my-listings" name="my-listings" options={{ href: null }} />,
        <Tabs.Screen key="driver-jobs" name="driver-jobs" options={{ href: null }} />,
        <Tabs.Screen key="driver-earnings" name="driver-earnings" options={{ href: null }} />,
      ]
    : isDriver
    ? [
        <Tabs.Screen key="index" name="index" options={{ title: 'Dashboard', tabBarIcon: tabIcon(LayoutDashboard) }} />,
        // Driver Go switched off: an existing driver account keeps Home, Messages and Profile only.
        ...(FEATURES.driverGo
          ? [
              <Tabs.Screen key="driver-jobs" name="driver-jobs" options={{ title: 'Trips', tabBarIcon: tabIcon(Briefcase) }} />,
              <Tabs.Screen key="driver-earnings" name="driver-earnings" options={{ title: 'Earnings', tabBarIcon: tabIcon(Wallet) }} />,
            ]
          : hiddenDriverScreens),
        <Tabs.Screen key="messages" name="messages" options={{ title: 'Messages', tabBarIcon: MessagesIcon }} />,
        <Tabs.Screen key="profile" name="profile" options={{ title: 'Profile', tabBarIcon: tabIcon(User) }} />,
            <Tabs.Screen key="notifications" name="notifications" options={{ href: null }} />,
        <Tabs.Screen key="bookings" name="bookings" options={{ href: null }} />,
        <Tabs.Screen key="shop" name="shop" options={{ href: null }} />,
        <Tabs.Screen key="providers" name="providers" options={{ href: null }} />,
        <Tabs.Screen key="escrow" name="escrow" options={{ href: null }} />,
        <Tabs.Screen key="activity" name="activity" options={{ href: null }} />,
        <Tabs.Screen key="opportunities" name="opportunities" options={{ href: null }} />,
        <Tabs.Screen key="orders" name="orders" options={{ href: null }} />,
        <Tabs.Screen key="jobs" name="jobs" options={{ href: null }} />,
        <Tabs.Screen key="quotes" name="quotes" options={{ href: null }} />,
        <Tabs.Screen key="operations" name="operations" options={{ href: null }} />,
      ]
    : role === 'ADMIN'
      ? [
          <Tabs.Screen key="index" name="index" options={{ title: 'Overview', tabBarIcon: tabIcon(Gauge) }} />,
          <Tabs.Screen key="providers" name="providers" options={{ title: 'Providers', tabBarIcon: tabIcon(Wrench) }} />,
          <Tabs.Screen key="operations" name="operations" options={{ title: 'Operations', tabBarIcon: tabIcon(ClipboardList) }} />,
          <Tabs.Screen key="escrow" name="escrow" options={{ title: 'Payments', tabBarIcon: tabIcon(Landmark) }} />,
          <Tabs.Screen key="activity" name="activity" options={{ title: 'Activity', tabBarIcon: tabIcon(Activity) }} />,
          <Tabs.Screen key="notifications" name="notifications" options={{ href: null }} />,
          <Tabs.Screen key="profile" name="profile" options={{ title: 'Profile', tabBarIcon: tabIcon(User) }} />,
          <Tabs.Screen key="bookings" name="bookings" options={{ href: null }} />,
          <Tabs.Screen key="messages" name="messages" options={{ href: null }} />,
          <Tabs.Screen key="shop" name="shop" options={{ href: null }} />,
          <Tabs.Screen key="opportunities" name="opportunities" options={{ href: null }} />,
          <Tabs.Screen key="orders" name="orders" options={{ href: null }} />,
          <Tabs.Screen key="my-listings" name="my-listings" options={{ href: null }} />,
          <Tabs.Screen key="jobs" name="jobs" options={{ href: null }} />,
          <Tabs.Screen key="quotes" name="quotes" options={{ href: null }} />,
          ...hiddenDriverScreens,
        ]
      : role === 'PROVIDER' || role === 'BOTH'
        ? [
            <Tabs.Screen key="index" name="index" options={{ title: 'Dashboard', tabBarIcon: tabIcon(LayoutDashboard) }} />,
            <Tabs.Screen key="opportunities" name="opportunities" options={{ title: 'Opportunities', tabBarIcon: tabIcon(Radar) }} />,
            <Tabs.Screen key="orders" name="orders" options={{ title: 'Orders', tabBarIcon: tabIcon(Package) }} />,
            <Tabs.Screen key="messages" name="messages" options={{ title: 'Messages', tabBarIcon: MessagesIcon }} />,
            <Tabs.Screen key="notifications" name="notifications" options={{ title: 'Alerts', tabBarIcon: tabIcon(Bell) }} />,
            <Tabs.Screen key="profile" name="profile" options={{ title: 'Profile', tabBarIcon: tabIcon(User) }} />,
            <Tabs.Screen key="providers" name="providers" options={{ href: null }} />,
            <Tabs.Screen key="escrow" name="escrow" options={{ href: null }} />,
            <Tabs.Screen key="activity" name="activity" options={{ href: null }} />,
            <Tabs.Screen key="bookings" name="bookings" options={{ href: null }} />,
            <Tabs.Screen key="shop" name="shop" options={{ href: null }} />,
            <Tabs.Screen key="my-listings" name="my-listings" options={{ href: null }} />,
            <Tabs.Screen key="jobs" name="jobs" options={{ href: null }} />,
            <Tabs.Screen key="quotes" name="quotes" options={{ href: null }} />,
            <Tabs.Screen key="operations" name="operations" options={{ href: null }} />,
            ...hiddenDriverScreens,
          ]
        : [
            <Tabs.Screen key="index" name="index" options={{ title: 'Home', tabBarIcon: tabIcon(House) }} />,
            <Tabs.Screen key="bookings" name="bookings" options={{ title: 'Bookings', tabBarIcon: tabIcon(CalendarDays) }} />,
            <Tabs.Screen key="messages" name="messages" options={{ title: 'Messages', tabBarIcon: MessagesIcon }} />,
            <Tabs.Screen key="shop" name="shop" options={{ title: 'Shop', tabBarIcon: tabIcon(ShoppingBag) }} />,
            <Tabs.Screen key="notifications" name="notifications" options={{ href: null }} />,
            <Tabs.Screen key="profile" name="profile" options={{ title: 'Profile', tabBarIcon: tabIcon(User) }} />,
            <Tabs.Screen key="providers" name="providers" options={{ href: null }} />,
            <Tabs.Screen key="escrow" name="escrow" options={{ href: null }} />,
            <Tabs.Screen key="activity" name="activity" options={{ href: null }} />,
            <Tabs.Screen key="opportunities" name="opportunities" options={{ href: null }} />,
            <Tabs.Screen key="orders" name="orders" options={{ href: null }} />,
            <Tabs.Screen key="my-listings" name="my-listings" options={{ href: null }} />,
            <Tabs.Screen key="jobs" name="jobs" options={{ href: null }} />,
            <Tabs.Screen key="quotes" name="quotes" options={{ href: null }} />,
            <Tabs.Screen key="operations" name="operations" options={{ href: null }} />,
            ...hiddenDriverScreens,
          ];

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: palette.accent,
        tabBarInactiveTintColor: palette.textMuted,
        tabBarStyle: {
          backgroundColor: palette.surface,
          borderTopColor: palette.borderStrong,
          borderTopWidth: 1,
          height: 58 + insets.bottom,
          paddingBottom: insets.bottom,
          paddingTop: 6,
        },
        // Five names share the width: past 1.4 they would be cut.
        tabBarLabelStyle: { fontFamily: fontFamilyMedium, fontSize: 10 * labelScale, lineHeight: 12 * labelScale },
      }}
    >
      {screens}
    </Tabs>
  );
}

const styles = StyleSheet.create({
  unreadDot: {
    position: 'absolute',
    top: -2,
    right: -3,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: palette.accent,
  },
});
