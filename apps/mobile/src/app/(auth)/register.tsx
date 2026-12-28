import { useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useAuth } from '@/hooks/useAuth';
import { apiClient } from '@/services/api-client';
import { useRouter, useLocalSearchParams } from 'expo-router';
import * as Location from 'expo-location';
import { LOCATION_PURPOSE, currentPosition, requestForegroundLocation } from '@/lib/location-disclosure';
import {
  AuthBottom,
  AuthButton,
  AuthField,
  AuthFooter,
  AuthPill,
  AuthScreen,
  AuthTabs,
  AuthTitle,
  authText,
} from '@/components/AuthForm';
import { accountInterface } from '@/auth/entryRole';
import { palette, spacing, displayFamily } from '@/theme';
import { notice } from '@/lib/confirm';
import { setDocumentsPrompt } from '@/lib/documents-prompt';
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
  const [showPassword, setShowPassword] = useState(false);
  const [locating, setLocating] = useState(false);
  const [loading, setLoading] = useState(false);
  const [otpSent, setOtpSent] = useState(false);
  const [sendingOtp, setSendingOtp] = useState(false);
  const { register } = useAuth();
  const router = useRouter();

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
      const position = await currentPosition();
      const { latitude, longitude } = position.coords;
      let address = '';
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
        // Keep the typed address (as it is now, not as it was before the wait).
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
      // Set before the call: the app opens as soon as sign-up succeeds.
      setDocumentsPrompt(isProvider);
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
      setDocumentsPrompt(false);
      notice('Registration failed', error.message || 'Unable to register');
    } finally {
      setLoading(false);
    }
  }

  const isProvider = form.role !== 'CUSTOMER';
  /** Log in opens on the side they were signing up for. */
  const loginRole = accountInterface({ providerProfile: isProvider ? { providerType: form.providerType } : null });

  return (
    <AuthScreen back>
      <AuthTitle
        title="Create account"
        line={isProvider ? 'Add your business and get requests.' : 'Book repairs and order parts near you.'}
      />

      <View style={styles.tabs}>
        <AuthTabs
          tabs={[
            { key: 'CUSTOMER', label: 'Customer' },
            { key: 'PROVIDER', label: 'Provider' },
          ]}
          selected={isProvider ? 'PROVIDER' : 'CUSTOMER'}
          onSelect={(role) => setForm((current) => ({ ...current, role }))}
        />
      </View>

      <View style={styles.names}>
        <View style={styles.name}>
          <AuthField
            label="First name"
            placeholder="First name"
            value={form.firstName}
            onChangeText={(t) => setForm((current) => ({ ...current, firstName: t }))}
          />
        </View>
        <View style={styles.name}>
          <AuthField
            label="Last name"
            placeholder="Last name"
            value={form.lastName}
            onChangeText={(t) => setForm((current) => ({ ...current, lastName: t }))}
          />
        </View>
      </View>

      <AuthField
        label="Phone"
        placeholder="+91 98765 43210"
        value={form.phone}
        onChangeText={(t) => {
          // A new number invalidates any code sent to the previous one.
          setOtpSent(false);
          setForm((current) => ({ ...current, phone: t, otpCode: '' }));
        }}
        keyboardType="phone-pad"
        autoComplete="tel"
        action={{
          label: sendingOtp ? 'Sending…' : otpSent ? 'Resend code' : 'Send code',
          onPress: () => void handleSendOtp(),
          disabled: sendingOtp || !form.phone.trim(),
        }}
      />
      {otpSent && (
        <AuthField
          label="Verification code"
          placeholder="6-digit code"
          value={form.otpCode}
          onChangeText={(t) => setForm((current) => ({ ...current, otpCode: t.replace(/\D/g, '').slice(0, 6) }))}
          keyboardType="number-pad"
          autoComplete="sms-otp"
          maxLength={6}
        />
      )}
      <AuthField
        label="Email"
        placeholder="you@gmail.com"
        value={form.email}
        onChangeText={(t) => setForm((current) => ({ ...current, email: t }))}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
      />
      <AuthField
        label="Password"
        placeholder="Choose a password"
        value={form.password}
        onChangeText={(t) => setForm((current) => ({ ...current, password: t }))}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry={!showPassword}
        autoComplete="new-password"
        action={{
          label: showPassword ? 'Hide' : 'Show',
          accessibilityLabel: showPassword ? 'Hide password' : 'Show password',
          onPress: () => setShowPassword((value) => !value),
        }}
      />
      <Text style={[authText.help, styles.help]}>At least 8 characters, with a letter and a number.</Text>

      {isProvider && (
        <View style={styles.business}>
          <Text style={styles.heading} accessibilityRole="header">
            Your business
          </Text>
          <AuthField
            label="Business name"
            placeholder="e.g. Sharma Motors"
            value={form.businessName}
            onChangeText={(t) => setForm((current) => ({ ...current, businessName: t }))}
          />

          <Text style={[authText.label, styles.pillsLabel]}>Provider type</Text>
          <View style={styles.pills}>
            {PROVIDER_TYPES.map((type) => (
              <AuthPill
                key={type.value}
                label={type.label}
                selected={form.providerType === type.value}
                onPress={() => setForm((current) => ({ ...current, providerType: type.value }))}
                style={styles.pill}
              />
            ))}
          </View>

          {form.providerType === 'TOWING' ? (
            <>
              <Text style={[authText.label, styles.pillsLabel]}>Towing equipment</Text>
              <View style={styles.pills}>
                {TOWING_TYPES.map((type) => {
                  const selected = form.towingVehicleTypes.includes(type.value);
                  return (
                    <AuthPill
                      key={type.value}
                      label={type.label}
                      selected={selected}
                      onPress={() =>
                        setForm((current) => ({
                          ...current,
                          towingVehicleTypes: selected
                            ? current.towingVehicleTypes.filter((value) => value !== type.value)
                            : [...current.towingVehicleTypes, type.value],
                        }))
                      }
                      style={styles.pill}
                    />
                  );
                })}
              </View>
            </>
          ) : null}

          <AuthField
            label="Business address"
            placeholder="Street, area, city"
            value={form.address}
            onChangeText={(t) => setForm((current) => ({ ...current, address: t }))}
            multiline
          />
          <View style={styles.location}>
            <AuthButton
              outlined
              title={
                locating
                  ? 'Getting location…'
                  : form.latitude !== null
                    ? 'Location set. Update it'
                    : 'Use my current location'
              }
              onPress={() => void captureCurrentLocation()}
              disabled={locating}
              busy={locating}
            />
          </View>
          <Text style={[authText.help, styles.help]}>
            Customers see your address only after they book a drop-off or collection with you, never your exact pin.
          </Text>

          <AuthField
            label="About your business"
            placeholder="Services, specialties, years of experience"
            value={form.description}
            onChangeText={(t) => setForm((current) => ({ ...current, description: t }))}
            multiline
          />
        </View>
      )}

      <AuthBottom>
        <Text style={[authText.help, styles.terms]}>
          By signing up you agree to the{' '}
          <Text style={styles.termsLink} onPress={() => void WebBrowser.openBrowserAsync(LEGAL_URLS.terms)} accessibilityRole="link">
            Terms of Service
          </Text>
          {' '}(no tolerance for abusive content or users) and the{' '}
          <Text style={styles.termsLink} onPress={() => void WebBrowser.openBrowserAsync(LEGAL_URLS.privacy)} accessibilityRole="link">
            Privacy Policy
          </Text>
          .
        </Text>
        <AuthButton
          title={loading ? 'Creating account…' : 'Create account'}
          accessibilityLabel="Create account"
          onPress={() => void handleRegister()}
          disabled={loading}
          busy={loading}
        />
        <AuthFooter text="Already have an account?" link="Log in" onPress={() => router.push({ pathname: '/(auth)/login', params: { roleKey: loginRole } })} />
      </AuthBottom>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  tabs: { marginTop: spacing.lg },
  names: { flexDirection: 'row', gap: spacing.md },
  name: { flex: 1 },
  help: { marginTop: spacing.sm },
  business: {
    marginTop: spacing.xl,
    paddingTop: spacing.xl,
    borderTopWidth: 1,
    borderTopColor: palette.border,
  },
  heading: { fontFamily: displayFamily, fontSize: 22, lineHeight: 28, color: palette.textPrimary },
  pillsLabel: { marginTop: spacing.lg, marginBottom: spacing.sm },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  pill: { flexBasis: '45%', flexGrow: 1 }, // two per row
  location: { marginTop: spacing.md },
  terms: { marginBottom: spacing.lg },
  termsLink: { color: palette.accent, fontWeight: '600' },
});
