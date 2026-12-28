import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { View, Text, TextInput, StyleSheet, Pressable } from 'react-native';
import { useAuth } from '@/hooks/useAuth';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { fontFamily, palette, spacing } from '@/theme';
import {
  AuthBottom,
  AuthButton,
  AuthField,
  AuthFooter,
  AuthPill,
  AuthScreen,
  AuthTabs,
  AuthTitle,
  useShortScreen,
  authText,
} from '@/components/AuthForm';
import { roleButtonLabel, type EntryRole } from '@/auth/entryRole';
import { ApiError } from '@/services/api-client';

/** Login: white page, Customer / Provider tabs, provider kinds as pills (user, 24 Dec 2026). */

const COPY: Record<EntryRole, { title: string; line: string }> = {
  CUSTOMER: {
    title: 'Get your car fixed nearby',
    line: 'Tell us the problem and compare quotes from local garages.',
  },
  MECHANIC: {
    title: 'Bring more cars to your garage',
    line: 'See repair requests near you and send your quote.',
  },
  DEALER: {
    title: 'Sell more car parts nearby',
    line: 'See part requests near you and send your price.',
  },
  OTHER: {
    title: 'Get towing and roadside jobs',
    line: 'See drivers near you who need help and send your quote.',
  },
};

const PROVIDER_ROLES: EntryRole[] = ['MECHANIC', 'DEALER', 'OTHER'];

export default function LoginScreen() {
  const router = useRouter();
  const { login } = useAuth();
  // Set when they come from the sign-up page.
  const { roleKey } = useLocalSearchParams<{ roleKey?: string }>();
  const [role, setRole] = useState<EntryRole>(PROVIDER_ROLES.find((key) => key === roleKey) ?? 'CUSTOMER');
  const [emailOrPhone, setEmailOrPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorNote, setErrorNote] = useState<string | null>(null);
  // Admin accounts: the server asks for an authenticator code (and, the first time, sets it up).
  const [totp, setTotp] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);

  // "Provider" only groups the three business roles; it is never a role itself.
  const isProvider = role !== 'CUSTOMER';
  const short = useShortScreen();

  function pickRole(next: EntryRole) {
    setRole(next);
    setErrorNote(null);
  }

  const canSubmit =
    emailOrPhone.trim().length > 0 &&
    password.length > 0 &&
    (!totp || /^\d{6}$/.test(totpCode)) &&
    !loading;

  async function handleLogin() {
    if (!canSubmit) return;
    setLoading(true);
    setErrorNote(null);
    try {
      await login(emailOrPhone.trim(), password, role, totp ? totpCode : undefined);
      if (mounted.current) {
        router.replace('/(app)');
      }
    } catch (err: any) {
      if (mounted.current) {
        const code = err instanceof ApiError ? err.body?.code : undefined;
        // TOTP_NOT_PROVISIONED has no code to type: only the message is shown.
        if (code === 'TOTP_REQUIRED' || code === 'TOTP_INVALID') {
          setTotp(true);
          setTotpCode('');
        }
        setErrorNote(err?.message || 'Invalid email/phone or password');
      }
    } finally {
      if (mounted.current) {
        setLoading(false);
      }
    }
  }

  return (
    <AuthScreen>
      <AuthTabs
        tabs={[
          { key: 'customer', label: 'Customer', accessibilityLabel: 'Sign in as Customer' },
          { key: 'provider', label: 'Provider', accessibilityLabel: 'Sign in as Provider' },
        ]}
        selected={isProvider ? 'provider' : 'customer'}
        onSelect={(tab) => {
          if (tab === 'customer') pickRole('CUSTOMER');
          else if (!isProvider) pickRole('MECHANIC');
        }}
      />

      {isProvider ? (
        <View style={styles.pills}>
          {PROVIDER_ROLES.map((key) => (
            <AuthPill
              key={key}
              label={roleButtonLabel(key)}
              accessibilityLabel={`Sign in as ${roleButtonLabel(key)}`}
              selected={role === key}
              onPress={() => pickRole(key)}
              style={key === 'MECHANIC' ? styles.pillWide : styles.pill}
            />
          ))}
        </View>
      ) : null}

      {/* The provider side has one row more: on a small phone the sentence would push "Log in" off the screen. */}
      <AuthTitle title={COPY[role].title} line={isProvider && short ? undefined : COPY[role].line} />

      <AuthField
        label="Email or phone"
        accessibilityLabel="Email address or phone"
        placeholder="you@gmail.com"
        value={emailOrPhone}
        onChangeText={(value) => {
          setEmailOrPhone(value);
          setErrorNote(null);
        }}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        textContentType="username"
        keyboardType="email-address"
        returnKeyType="next"
        submitBehavior="submit" // keeps the keyboard open on the way to the password
        onSubmitEditing={() => passwordRef.current?.focus()}
      />

      <AuthField
        ref={passwordRef}
        label="Password"
        placeholder="Your password"
        value={password}
        onChangeText={(value) => {
          setPassword(value);
          setErrorNote(null);
        }}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="password"
        textContentType="password"
        secureTextEntry={!showPassword}
        returnKeyType="go"
        onSubmitEditing={() => void handleLogin()}
        action={{
          label: showPassword ? 'Hide' : 'Show',
          accessibilityLabel: showPassword ? 'Hide password' : 'Show password',
          onPress: () => setShowPassword((value) => !value),
        }}
      />

      {totp ? (
        <AuthField
          label="Authenticator code"
          placeholder="6-digit code"
          value={totpCode}
          onChangeText={(value) => {
            setTotpCode(value.replace(/\D/g, '').slice(0, 6));
            setErrorNote(null);
          }}
          keyboardType="number-pad"
          textContentType="oneTimeCode"
          autoComplete="one-time-code"
          maxLength={6}
          returnKeyType="go"
          onSubmitEditing={() => void handleLogin()}
        />
      ) : null}

      <Pressable
        accessibilityRole="link"
        accessibilityLabel="Forgot password"
        onPress={() => router.push('/(auth)/forgot-password')}
        style={styles.forgot}
      >
        <Text style={authText.link}>Forgot password?</Text>
      </Pressable>

      {errorNote ? (
        <Text style={styles.errorNote} accessibilityLiveRegion="polite">
          {errorNote}
        </Text>
      ) : null}

      <AuthBottom>
        <AuthButton
          title={loading ? 'Logging in…' : 'Log in'}
          accessibilityLabel="Log in"
          onPress={() => void handleLogin()}
          disabled={!canSubmit}
          busy={loading}
        />
        <AuthFooter
          text="New to Weyro?"
          link="Create account"
          onPress={() => router.push({ pathname: '/(auth)/register', params: { roleKey: role } })}
        />
      </AuthBottom>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.lg },
  // About 2:1:1, but starting from the text width so "Mechanic / Garage" stays on one line at 360 wide.
  pillWide: { flexGrow: 2, flexShrink: 1 },
  pill: { flexGrow: 1, flexShrink: 1 },
  forgot: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', marginTop: spacing.xs },
  errorNote: {
    fontFamily,
    fontSize: 15,
    lineHeight: 21,
    color: palette.danger,
    marginTop: spacing.xs,
  },
});
