import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useAuth } from '@/hooks/useAuth';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  AuthBottom,
  AuthButton,
  AuthField,
  AuthFooter,
  AuthScreen,
  AuthTitle,
  authText,
} from '@/components/AuthForm';
import { spacing } from '@/theme';
import { notice } from '@/lib/confirm';

export default function ResetPasswordScreen() {
  const { phone: phoneParam } = useLocalSearchParams<{ phone?: string }>();
  const [phone, setPhone] = useState(phoneParam ?? '');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const { resetPassword } = useAuth();
  const router = useRouter();

  async function handleReset() {
    if (!phone || !code || !newPassword) {
      notice('Error', 'Please fill in all fields');
      return;
    }
    if (newPassword.length < 8) {
      notice('Error', 'Password must be at least 8 characters');
      return;
    }
    setLoading(true);
    try {
      await resetPassword(phone, code, newPassword);
      router.replace('/(auth)/login');
    } catch (error: any) {
      notice('Reset failed', error.message || 'Unable to reset password');
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthScreen back>
      <AuthTitle
        title="Set a new password"
        line="If this number has a Weyro account, you will get a 6-digit code by text."
      />
      <AuthField
        label="Phone"
        placeholder="+91 98765 43210"
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
        autoComplete="tel"
      />
      <AuthField
        label="Verification code"
        placeholder="6-digit code"
        value={code}
        onChangeText={setCode}
        keyboardType="number-pad"
        autoComplete="sms-otp"
        maxLength={6}
      />
      <AuthField
        label="New password"
        placeholder="Choose a password"
        value={newPassword}
        onChangeText={setNewPassword}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="new-password"
        secureTextEntry={!showPassword}
        action={{
          label: showPassword ? 'Hide' : 'Show',
          accessibilityLabel: showPassword ? 'Hide password' : 'Show password',
          onPress: () => setShowPassword((value) => !value),
        }}
      />
      <Text style={[authText.help, styles.help]}>At least 8 characters.</Text>
      <AuthBottom>
        <AuthButton
          title={loading ? 'Saving…' : 'Save new password'}
          onPress={() => void handleReset()}
          disabled={loading}
          busy={loading}
        />
        <AuthFooter text="No code?" link="Go back and resend" onPress={() => router.back()} />
      </AuthBottom>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({ help: { marginTop: spacing.sm } });
