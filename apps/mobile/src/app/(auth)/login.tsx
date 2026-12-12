import { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Pressable,
  Linking,
} from 'react-native';
import { Image } from 'expo-image';
import {
  Mail,
  Lock,
  Eye,
  EyeOff,
  ArrowRight,
  UserRound,
  Package,
  Wrench,
  Ellipsis,
  ShieldCheck,
} from 'lucide-react-native';
import { useAuth } from '@/hooks/useAuth';
import { useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import {
  palette,
  radii,
  spacing,
  typography,
  displayFamily,
  fontFamilyMono,
} from '@/theme';
import { PressableScale } from '@/components/ui';
import { type EntryRole } from '@/auth/entryRole';
import { ApiError } from '@/services/api-client';

/**
 * Login — full-bleed automotive artwork with a rigid work-order form sheet.
 * No role selector and no decorative glow: the form is the object.
 */

const HERO_CAR =
  'https://images.unsplash.com/photo-1555215695-3004980ad54e?auto=format&fit=crop&w=1400&q=85';

const ROLES: { key: EntryRole; label: string; Icon: typeof UserRound }[] = [
  { key: 'CUSTOMER', label: 'Customer', Icon: UserRound },
  { key: 'DEALER', label: 'Dealer', Icon: Package },
  { key: 'MECHANIC', label: 'Mechanic / Garage', Icon: Wrench },
  { key: 'OTHER', label: 'Other', Icon: Ellipsis },
];

export default function LoginScreen() {
  const router = useRouter();
  const { login } = useAuth();
  const [role, setRole] = useState<EntryRole>('CUSTOMER');
  const [emailOrPhone, setEmailOrPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorNote, setErrorNote] = useState<string | null>(null);
  // Admin accounts: the server asks for an authenticator code (and, the first time, sets it up).
  const [totp, setTotp] = useState<{ setup?: { totpSecret: string; otpauthUrl: string } } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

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
        if (typeof code === 'string' && code.startsWith('TOTP_')) {
          setTotp((prev) => ({ setup: err.body?.details ?? prev?.setup }));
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
    <View style={styles.container}>
      {/* Always over a dark photo: light status-bar icons in both themes */}
      <StatusBar style="light" />
      <Image
        source={{ uri: HERO_CAR }}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        transition={200}
      />
      <View style={styles.scrimTop} />
      <View style={styles.scrimBottom} />

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.flex}
      >
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Text style={styles.wordmark}>weyro</Text>

          <Text style={styles.headline}>
            Your vehicle.{'\n'}
            <Text style={styles.headlineAccent}>Our</Text> responsibility.
          </Text>
          <Text style={styles.subline}>
            Parts, repair and roadside help from verified providers.
          </Text>

          <View style={styles.form}>
            <View style={styles.formHead}>
              <Text style={styles.formTitle}>Log in</Text>
            </View>

            <View style={styles.roleSection}>
              <Text style={styles.label}>Sign in as</Text>
              <View style={styles.roleRow}>
                {ROLES.map(({ key, label, Icon }) => {
                  const selected = role === key;
                  return (
                    <PressableScale
                      key={key}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`Sign in as ${label}`}
                      onPress={() => {
                        setRole(key);
                        setErrorNote(null);
                      }}
                      scaleTo={0.98}
                      style={[styles.roleTab, selected && styles.roleTabSelected]}
                    >
                      <Icon
                        size={15}
                        color={selected ? ON_PHOTO_ACCENT : palette.textMuted}
                        strokeWidth={1.8}
                      />
                      <Text
                        style={[
                          styles.roleText,
                          selected && styles.roleTextSelected,
                        ]}
                      >
                        {label}
                      </Text>
                    </PressableScale>
                  );
                })}
              </View>
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>Email or phone</Text>
              <View style={styles.inputShell}>
                <Mail size={16} color={palette.textMuted} strokeWidth={1.8} />
                <TextInput
                  accessibilityLabel="Email address or phone"
                  style={styles.input}
                  placeholder="you@example.com"
                  placeholderTextColor={palette.textMuted}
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
              </View>
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>Password</Text>
              <View style={styles.inputShell}>
                <Lock size={16} color={palette.textMuted} strokeWidth={1.8} />
                <TextInput
                  accessibilityLabel="Password"
                  style={styles.input}
                  placeholder="Your password"
                  placeholderTextColor={palette.textMuted}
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
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    showPassword ? 'Hide password' : 'Show password'
                  }
                  onPress={() => setShowPassword((value) => !value)}
                  hitSlop={8}
                  style={styles.eyeButton}
                >
                  {showPassword ? (
                    <EyeOff
                      size={17}
                      color={palette.textSecondary}
                      strokeWidth={1.8}
                    />
                  ) : (
                    <Eye
                      size={17}
                      color={palette.textSecondary}
                      strokeWidth={1.8}
                    />
                  )}
                </Pressable>
              </View>
            </View>

            {totp ? (
              <View style={styles.field}>
                {totp.setup ? (
                  <View style={styles.totpSetup}>
                    <Text style={styles.totpText}>
                      First admin sign-in: add Weyro Admin to an authenticator app (Google Authenticator,
                      Microsoft Authenticator or Authy). Open it from the link below, or type this key in the app:
                    </Text>
                    <Text selectable style={styles.totpKey}>
                      {totp.setup.totpSecret.replace(/(.{4})/g, '$1 ').trim()}
                    </Text>
                    <Pressable
                      accessibilityRole="link"
                      accessibilityLabel="Open authenticator app"
                      onPress={() => void Linking.openURL(totp.setup!.otpauthUrl).catch(() => undefined)}
                      hitSlop={8}
                    >
                      <Text style={styles.totpLink}>Open authenticator app</Text>
                    </Pressable>
                  </View>
                ) : null}
                <Text style={styles.label}>Authenticator code</Text>
                <View style={styles.inputShell}>
                  <ShieldCheck size={16} color={palette.textMuted} strokeWidth={1.8} />
                  <TextInput
                    accessibilityLabel="Authenticator code"
                    style={styles.input}
                    placeholder="6-digit code"
                    placeholderTextColor={palette.textMuted}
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
                </View>
              </View>
            ) : null}

            <View style={styles.forgotRow}>
              <Pressable
                accessibilityRole="link"
                accessibilityLabel="Forgot password"
                onPress={() => router.push('/(auth)/forgot-password')}
              >
                <Text style={styles.link}>Forgot password?</Text>
              </Pressable>
            </View>

            {errorNote ? (
              <Text
                style={styles.errorNote}
                accessibilityLiveRegion="polite"
              >
                {errorNote}
              </Text>
            ) : null}

            <PressableScale
              accessibilityRole="button"
              accessibilityLabel="Log in"
              accessibilityState={{ disabled: !canSubmit, busy: loading }}
              style={[styles.loginBtn, !canSubmit && styles.loginBtnDisabled]}
              onPress={() => void handleLogin()}
              disabled={!canSubmit}
              scaleTo={0.99}
            >
              <Text style={styles.loginText}>
                {loading ? 'Logging in…' : 'Log in'}
              </Text>
              <ArrowRight
                size={18}
                color={palette.onPrimaryButton}
                strokeWidth={2}
              />
            </PressableScale>

            <View style={styles.footerRow}>
              <Text style={styles.footerText}>New to Weyro?</Text>
              <Pressable
                accessibilityRole="link"
                accessibilityLabel="Create account"
                onPress={() => router.push({ pathname: '/(auth)/register', params: { roleKey: role } })}
                hitSlop={8}
              >
                <Text style={styles.link}>Create account</Text>
              </Pressable>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

// The whole form sits on the dark photo shade, so its text uses on-photo colours in the light theme:
// brand orange reads well on the dark shade (~6:1) where the page's deeper orange would not.
const ON_PHOTO_ACCENT = '#FF5A1F';
const ON_PHOTO_DANGER = '#FF8A80';

const styles = StyleSheet.create({
  totpSetup: { gap: spacing.xs, marginBottom: spacing.sm },
  totpText: { ...typography.caption, color: palette.onPhotoMuted },
  totpKey: { fontFamily: fontFamilyMono, fontSize: 15, letterSpacing: 1, color: palette.onPhoto },
  totpLink: { ...typography.caption, color: ON_PHOTO_ACCENT, textDecorationLine: 'underline' },
  container: {
    flex: 1,
    backgroundColor: palette.canvas,
  },
  flex: { flex: 1 },
  scrimTop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(16, 18, 20, 0.58)',
  },
  scrimBottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: '58%',
    backgroundColor: 'rgba(16, 18, 20, 0.82)',
  },
  scroll: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xxl,
  },
  wordmark: {
    fontFamily: displayFamily,
    color: palette.onPhoto,
    fontSize: 24,
    marginBottom: spacing.xl,
  },
  headline: {
    fontFamily: displayFamily,
    color: palette.onPhoto,
    fontSize: 30,
    lineHeight: 36,
    letterSpacing: -0.4,
  },
  headlineAccent: { color: palette.sos },
  subline: {
    ...typography.caption,
    color: palette.onPhotoMuted,
    marginTop: spacing.sm,
    maxWidth: 300,
  },
  form: {
    marginTop: spacing.xl,
    paddingVertical: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: palette.border,
  },
  formHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingBottom: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: palette.border,
  },
  formTitle: {
    fontFamily: displayFamily,
    fontSize: 18,
    color: palette.onPhoto,
  },
  field: { marginTop: spacing.md },
  label: {
    ...typography.label,
    color: palette.onPhotoMuted,
    marginBottom: 6,
  },
  roleSection: { marginTop: spacing.md },
  roleRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  roleTab: {
    flexBasis: '48%',
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 6,
    height: 48,
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
    backgroundColor: palette.surfaceAlt,
  },
  // Solid so the photo can't show through; bright orange reads on the dark shade.
  roleTabSelected: {
    borderColor: ON_PHOTO_ACCENT,
    backgroundColor: 'rgba(17, 19, 21, 0.92)',
  },
  roleText: {
    ...typography.label,
    color: palette.textSecondary,
    flexShrink: 1,
    textAlign: 'center',
  },
  roleTextSelected: { color: ON_PHOTO_ACCENT, fontWeight: '700' },
  inputShell: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    height: 52,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
    backgroundColor: palette.surfaceAlt,
  },
  input: {
    flex: 1,
    ...typography.body,
    color: palette.textPrimary,
    paddingVertical: 0,
  },
  eyeButton: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  forgotRow: {
    alignItems: 'flex-end',
    marginTop: spacing.sm,
    marginBottom: spacing.md,
  },
  link: { ...typography.captionMedium, color: ON_PHOTO_ACCENT },
  errorNote: {
    ...typography.caption,
    color: ON_PHOTO_DANGER,
    marginBottom: spacing.md,
  },
  loginBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    height: 48,
    borderRadius: radii.md,
    backgroundColor: palette.primaryButton,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.primaryButton,
    marginTop: spacing.xs,
  },
  loginBtnDisabled: { opacity: 0.45 },
  loginText: {
    ...typography.bodyMedium,
    color: palette.onPrimaryButton,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    marginTop: spacing.lg,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.border,
  },
  footerText: { ...typography.caption, color: palette.onPhotoMuted },
});
