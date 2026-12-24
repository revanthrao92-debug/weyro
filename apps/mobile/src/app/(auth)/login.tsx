import { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Pressable,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@/hooks/useAuth';
import { useRouter } from 'expo-router';
import { displayFamily, fontFamily, palette, spacing } from '@/theme';
import { AuthButton, AuthField, AuthPill, AuthTabs, authText } from '@/components/AuthForm';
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
  const insets = useSafeAreaInsets();
  const { login } = useAuth();
  const [role, setRole] = useState<EntryRole>('CUSTOMER');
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

  // "Provider" only groups the three business roles; it is never a role itself.
  const isProvider = role !== 'CUSTOMER';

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
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.container}
    >
      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: insets.top + spacing.xl, paddingBottom: insets.bottom + spacing.lg },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.wordmark}>Weyro</Text>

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

        <Text
          style={[authText.title, styles.title]}
          accessibilityRole="header"
          maxFontSizeMultiplier={1.6} // larger would break long words in the middle
        >
          {COPY[role].title}
        </Text>
        <Text style={authText.line}>{COPY[role].line}</Text>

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
        />

        <AuthField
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
          style={[styles.linkTarget, styles.forgot]}
        >
          <Text style={authText.link}>Forgot password?</Text>
        </Pressable>

        {errorNote ? (
          <Text style={styles.errorNote} accessibilityLiveRegion="polite">
            {errorNote}
          </Text>
        ) : null}

        <View style={styles.bottom}>
          <AuthButton
            title={loading ? 'Logging in…' : 'Log in'}
            accessibilityLabel="Log in"
            onPress={() => void handleLogin()}
            disabled={!canSubmit}
            busy={loading}
          />
          <View style={styles.footerRow}>
            <Text style={styles.footerText}>New to Weyro?</Text>
            <Pressable
              accessibilityRole="link"
              accessibilityLabel="Create account"
              onPress={() => router.push({ pathname: '/(auth)/register', params: { roleKey: role } })}
              style={styles.linkTarget}
            >
              <Text style={authText.link}>Create account</Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: palette.surface },
  scroll: { flexGrow: 1, paddingHorizontal: 28 },
  wordmark: {
    fontFamily: displayFamily,
    fontSize: 28,
    lineHeight: 36,
    color: palette.primaryButton,
    marginBottom: spacing.lg,
  },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.lg },
  // About 2:1:1, but starting from the text width so "Mechanic / Garage" stays on one line at 360 wide.
  pillWide: { flexGrow: 2, flexShrink: 1 },
  pill: { flexGrow: 1, flexShrink: 1 },
  title: { marginTop: spacing.xl },
  linkTarget: { minHeight: 44, justifyContent: 'center' },
  forgot: { alignSelf: 'flex-start', marginTop: spacing.xs },
  errorNote: {
    fontFamily,
    fontSize: 15,
    lineHeight: 21,
    color: palette.danger,
    marginTop: spacing.xs,
  },
  // Tall phones: the button and the row under it sit at the bottom.
  bottom: { marginTop: 'auto', paddingTop: spacing.xl },
  footerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  footerText: { fontFamily, fontSize: 15, lineHeight: 20, color: palette.textSecondary },
});
