import { useState } from 'react';
import {
  View,
  Text,
  Pressable,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { useAuth } from '@/hooks/useAuth';
import { apiClient } from '@/services/api-client';
import { useRouter, useLocalSearchParams } from 'expo-router';
import * as Location from 'expo-location';
import { LOCATION_PURPOSE, requestForegroundLocation } from '@/lib/location-disclosure';
import { Input, Chip, BackButton, Button } from '@/components/ui';
import { palette, spacing, radii, typography, displayFamily } from '@/theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { notice } from '@/lib/confirm';
import { FEATURES } from '@/config/features';
import * as WebBrowser from 'expo-web-browser';
import { LEGAL_URLS } from '@/config/contact';

type RoleOption = 'CUSTOMER' | 'PROVIDER' | 'BOTH';

const PROVIDER_TYPES = [
  { value: 'MECHANIC', label: 'Mechanic' },
  { value: 'GARAGE', label: 'Garage' },
  { value: 'DETAILING_STUDIO', label: 'Detailing studio' },
  { value: 'PARTS_DEALER', label: 'Parts dealer' },
  { value: 'TOWING', label: 'Towing' },
  { value: 'ROADSIDE', label: 'Roadside' },
  { value: 'DRIVER', label: 'Driver' },
].filter((type) => FEATURES.driverGo || type.value !== 'DRIVER'); // Driver Go off: no driver sign-up

const TOWING_TYPES = [
  { value: 'FLATBED', label: 'Flatbed' },
  { value: 'HOOK_AND_CHAIN', label: 'Hook & chain' },
  { value: 'MOTORCYCLE', label: 'Motorcycle' },
  { value: 'ANY', label: 'Any' },
] as const;

/** Role carried over from the Login screen's role buttons (Customer/Dealer/Mechanic). */
function roleFromParams(
  roleKey?: string | string[],
  apiRole?: string | string[]
): RoleOption {
  const key = Array.isArray(roleKey) ? roleKey[0] : roleKey;
  const api = Array.isArray(apiRole) ? apiRole[0] : apiRole;
  if (api === 'PROVIDER') return 'PROVIDER';
  if (key === 'DEALER' || key === 'MECHANIC' || key === 'OTHER') {
    return 'PROVIDER';
  }
  return 'CUSTOMER';
}

export default function RegisterScreen() {
  const { roleKey, apiRole } = useLocalSearchParams<{
    roleKey?: string;
    apiRole?: string;
  }>();
  const [form, setForm] = useState<{
    email: string;
    phone: string;
    otpCode: string;
    password: string;
    role: RoleOption;
    firstName: string;
    lastName: string;
    businessName: string;
    providerType: string;
    description: string;
    address: string;
    latitude: number | null;
    longitude: number | null;
    towingVehicleTypes: string[];
  }>({
    email: '',
    phone: '',
    otpCode: '',
    password: '',
    role: roleFromParams(roleKey, apiRole),
    firstName: '',
    lastName: '',
    businessName: '',
    providerType:
      (Array.isArray(roleKey) ? roleKey[0] : roleKey) === 'DEALER'
        ? 'PARTS_DEALER'
        : 'MECHANIC',
    description: '',
    address: '',
    latitude: null,
    longitude: null,
    towingVehicleTypes: [],
  });
  const [locating, setLocating] = useState(false);
  const [loading, setLoading] = useState(false);
  const [otpSent, setOtpSent] = useState(false);
  const [sendingOtp, setSendingOtp] = useState(false);
  const { register } = useAuth();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  async function captureCurrentLocation() {
    setLocating(true);
    try {
      const permission = await requestForegroundLocation(LOCATION_PURPOSE.businessAddress);
      if (!permission.granted) {
        notice(
          'Location needed',
          'Allow location access so customers can find your business.',
        );
        return;
      }
      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      const { latitude, longitude } = position.coords;
      let address = form.address;
      try {
        const [place] = await Location.reverseGeocodeAsync({
          latitude,
          longitude,
        });
        if (place) {
          address = [
            place.name,
            place.street,
            place.district ?? place.city,
            place.region,
            place.postalCode,
          ]
            .filter(Boolean)
            .join(', ');
        }
      } catch {
        // Keep the typed address; coordinates are still valid.
      }
      setForm((current) => ({
        ...current,
        latitude,
        longitude,
        address: address || current.address,
      }));
    } catch {
      notice('Could not get location', 'Enter your address and try again.');
    } finally {
      setLocating(false);
    }
  }

  /** H1: the phone must be verified with an SMS code before an account is created. */
  async function handleSendOtp() {
    if (!form.phone.trim()) {
      notice('Error', 'Enter your phone number first');
      return;
    }
    setSendingOtp(true);
    try {
      const phone = form.phone.trim();
      const { code } = await apiClient<{ code?: string }>('/auth/send-otp', {
        method: 'POST',
        body: JSON.stringify({ phone, purpose: 'register' }),
      });
      setOtpSent(true);
      if (code) {
        // Only the test server returns the code (it can't send SMS). Skip it if the number changed meanwhile.
        setForm((current) => (current.phone.trim() === phone ? { ...current, otpCode: code } : current));
        notice('Test server', `No SMS is sent here. Your code is ${code}; we filled it in for you.`);
      } else {
        notice('Code sent', 'We sent a 6-digit verification code to your phone.');
      }
    } catch (error: any) {
      notice('Could not send code', error.message || 'Please try again');
    } finally {
      setSendingOtp(false);
    }
  }

  async function handleRegister() {
    const { email, phone, otpCode, password, role, firstName, lastName, businessName } = form;
    if (!email || !phone || !password || !firstName || !lastName) {
      notice('Error', 'Please fill in all required fields');
      return;
    }
    if (!/^\d{6}$/.test(otpCode)) {
      notice('Verify your phone', 'Tap "Send code" and enter the 6-digit code we text you.');
      return;
    }
    if (
      password.length < 8 ||
      !/[A-Za-z]/.test(password) ||
      !/\d/.test(password)
    ) {
      notice(
        'Error',
        'Password must be at least 8 characters and include a letter and a number.',
      );
      return;
    }
    const isProvider = role === 'PROVIDER' || role === 'BOTH';
    if (isProvider) {
      if (!businessName.trim() || !form.address.trim()) {
        notice(
          'Business details needed',
          'Add your business name and address so customers can find you.',
        );
        return;
      }
      if (
        form.latitude === null ||
        form.longitude === null
      ) {
        notice(
          'Location needed',
          'Use your current location so Weyro can match nearby work.',
        );
        return;
      }
      if (
        form.providerType === 'TOWING' &&
        form.towingVehicleTypes.length === 0
      ) {
        notice(
          'Towing equipment needed',
          'Select at least one towing vehicle type.',
        );
        return;
      }
    }
    setLoading(true);
    try {
      await register({
        email,
        phone,
        otpCode,
        password,
        role,
        firstName,
        lastName,
        businessName: businessName || undefined,
        providerType: isProvider ? form.providerType : undefined,
        description: isProvider
          ? form.description.trim() || undefined
          : undefined,
        address: isProvider ? form.address.trim() : undefined,
        latitude: isProvider ? form.latitude ?? undefined : undefined,
        longitude: isProvider ? form.longitude ?? undefined : undefined,
        towingVehicleTypes:
          isProvider && form.providerType === 'TOWING'
            ? form.towingVehicleTypes
            : undefined,
      });
      router.replace('/(app)');
    } catch (error: any) {
      notice('Registration failed', error.message || 'Unable to register');
    } finally {
      setLoading(false);
    }
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.container, { paddingTop: insets.top }]}
    >
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.topBar}>
          <BackButton />
          <Text style={styles.eyebrow}>New account</Text>
          <View style={styles.topBarSpacer} />
        </View>

        <View style={styles.header}>
          <Text style={styles.title}>Create account</Text>
          <Text style={styles.subtitle}>
            Join Weyro to book repairs and order parts
          </Text>
        </View>

        <View>
          <Input
            label="Email"
            placeholder="you@example.com"
            value={form.email}
            onChangeText={(t) => setForm({ ...form, email: t })}
            autoCapitalize="none"
            autoCompleteType="email"
          />
          <Input
            label="Phone"
            placeholder="+91 98765 43210"
            value={form.phone}
            onChangeText={(t) => {
              // A new number invalidates any code sent to the previous one.
              setOtpSent(false);
              setForm({ ...form, phone: t, otpCode: '' });
            }}
            keyboardType="phone-pad"
            autoCompleteType="tel"
          />
          <Button
            title={sendingOtp ? 'Sending…' : otpSent ? 'Resend code' : 'Send code'}
            variant="secondary"
            onPress={() => void handleSendOtp()}
            loading={sendingOtp}
            disabled={sendingOtp || !form.phone.trim()}
          />
          {otpSent && (
            <Input
              label="Verification code"
              placeholder="6-digit code"
              value={form.otpCode}
              onChangeText={(t) => setForm({ ...form, otpCode: t.replace(/\D/g, '').slice(0, 6) })}
              keyboardType="number-pad"
              autoCompleteType="sms-otp"
              maxLength={6}
            />
          )}
          <Input
            label="Password"
            placeholder="••••••••"
            value={form.password}
            onChangeText={(t) => setForm({ ...form, password: t })}
            secureTextEntry
            autoCompleteType="new-password"
          />
          <Input
            label="First name"
            placeholder="First name"
            value={form.firstName}
            onChangeText={(t) => setForm({ ...form, firstName: t })}
          />
          <Input
            label="Last name"
            placeholder="Last name"
            value={form.lastName}
            onChangeText={(t) => setForm({ ...form, lastName: t })}
          />

          <Text style={styles.label}>Role</Text>
          <View style={styles.roleSelector}>
            {(['CUSTOMER', 'PROVIDER', 'BOTH'] as RoleOption[]).map((r) => (
              <View key={r} style={styles.roleChip}>
                <Chip
                  label={r === 'CUSTOMER' ? 'Customer' : r === 'PROVIDER' ? 'Provider' : 'Both'}
                  selected={form.role === r}
                  onPress={() => setForm({ ...form, role: r })}
                />
              </View>
            ))}
          </View>

          {form.role !== 'CUSTOMER' && (
            <>
              <Input
                label="Business name"
                placeholder="e.g. Sharma Motors"
                value={form.businessName}
                onChangeText={(t) => setForm({ ...form, businessName: t })}
              />

              <Text style={styles.label}>Provider type</Text>
              <View style={styles.roleSelector}>
                {PROVIDER_TYPES.map((type) => (
                  <View key={type.value} style={styles.roleChip}>
                    <Chip
                      label={type.label}
                      selected={form.providerType === type.value}
                      onPress={() =>
                        setForm({ ...form, providerType: type.value })
                      }
                    />
                  </View>
                ))}
              </View>

              {form.providerType === 'TOWING' ? (
                <>
                  <Text style={styles.label}>Towing equipment</Text>
                  <View style={styles.roleSelector}>
                    {TOWING_TYPES.map((type) => {
                      const selected = form.towingVehicleTypes.includes(
                        type.value,
                      );
                      return (
                        <View key={type.value} style={styles.roleChip}>
                          <Chip
                            label={type.label}
                            selected={selected}
                            onPress={() =>
                              setForm({
                                ...form,
                                towingVehicleTypes: selected
                                  ? form.towingVehicleTypes.filter(
                                      (value) => value !== type.value,
                                    )
                                  : [...form.towingVehicleTypes, type.value],
                              })
                            }
                          />
                        </View>
                      );
                    })}
                  </View>
                </>
              ) : null}

              <Input
                label="Business address"
                placeholder="Street, area, city"
                value={form.address}
                onChangeText={(t) => setForm({ ...form, address: t })}
                multiline
              />
              <Button
                title={
                  locating
                    ? 'Getting location…'
                    : form.latitude !== null
                      ? 'Location set — update'
                      : 'Use my current location'
                }
                variant="secondary"
                onPress={() => void captureCurrentLocation()}
                loading={locating}
                disabled={locating}
              />
              <Text style={styles.locationHelp}>
                Customers only see your approximate distance, never your exact
                pin.
              </Text>

              <Input
                label="About your business"
                placeholder="Services, specialties, years of experience"
                value={form.description}
                onChangeText={(t) => setForm({ ...form, description: t })}
                multiline
              />
            </>
          )}
        </View>

        <Text style={styles.agree}>
          By signing up you agree to the{' '}
          <Text style={styles.link} onPress={() => void WebBrowser.openBrowserAsync(LEGAL_URLS.terms)} accessibilityRole="link">
            Terms of Service
          </Text>
          {' '}(no tolerance for abusive content or users) and the{' '}
          <Text style={styles.link} onPress={() => void WebBrowser.openBrowserAsync(LEGAL_URLS.privacy)} accessibilityRole="link">
            Privacy Policy
          </Text>
          .
        </Text>

        <Pressable
          onPress={() => void handleRegister()}
          disabled={loading}
          accessibilityRole="button"
          accessibilityLabel="Sign up"
          style={[styles.signupBtn, loading && styles.signupBtnLoading]}
        >
          <Text style={styles.signupText}>
            {loading ? 'Creating account…' : 'Sign up'}
          </Text>
        </Pressable>

        <View style={styles.footer}>
          <Text style={styles.footerText}>
            Already have an account?{' '}
            <Text
              style={styles.link}
              onPress={() => router.push('/(auth)/login')}
              accessibilityRole="link"
              accessibilityLabel="Log in"
            >
              Log in
            </Text>
          </Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  agree: { ...typography.caption, color: palette.textMuted, textAlign: 'center', marginBottom: spacing.md },
  container: { flex: 1, backgroundColor: palette.canvas },
  scrollContent: { padding: spacing.xl, paddingBottom: spacing.xxl },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.lg,
  },
  topBarSpacer: { width: 44 },
  locationHelp: {
    ...typography.caption,
    color: palette.textMuted,
    marginTop: spacing.xs,
    marginBottom: spacing.sm,
  },
  eyebrow: {
    ...typography.label,
    color: palette.accent,
    letterSpacing: 2,
    textTransform: 'uppercase',
  },
  header: { marginBottom: spacing.xl },
  title: { ...typography.display, color: palette.textPrimary },
  subtitle: { ...typography.body, color: palette.textSecondary, marginTop: spacing.sm },
  label: {
    ...typography.captionMedium,
    color: palette.textSecondary,
    marginBottom: spacing.xs,
  },
  signupBtn: {
    height: 54,
    borderRadius: radii.md,
    backgroundColor: palette.primaryButton,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.xl,
  },
  signupBtnLoading: { opacity: 0.7 },
  signupText: {
    fontFamily: displayFamily,
    fontSize: 17,
    color: palette.onPrimaryButton,
  },
  roleSelector: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  roleChip: { flex: 1, minWidth: 90 },
  footer: { marginTop: spacing.xl, alignItems: 'center' },
  footerText: { ...typography.caption, color: palette.textSecondary },
  link: { ...typography.captionMedium, color: palette.accent },
});
