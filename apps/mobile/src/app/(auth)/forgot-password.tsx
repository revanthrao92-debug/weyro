import { useState } from 'react';
import { useRouter } from 'expo-router';
import { apiClient } from '@/services/api-client';
import {
  AuthBottom,
  AuthButton,
  AuthField,
  AuthFooter,
  AuthScreen,
  AuthTitle,
} from '@/components/AuthForm';
import { notice } from '@/lib/confirm';

export default function ForgotPasswordScreen() {
  const [phone, setPhone] = useState('');
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  async function handleSendOtp() {
    if (!phone) {
      notice('Error', 'Please enter your phone number');
      return;
    }
    setLoading(true);
    try {
      await apiClient('/auth/send-otp', {
        method: 'POST',
        body: JSON.stringify({ phone, purpose: 'reset_password' }),
      });
      // Never say whether the number has an account.
      notice('Check your messages', 'If this number has a Weyro account, you will get a 6-digit code by text.');
      // The backend's /auth/reset-password verifies the OTP itself (and rejects
      // already-verified OTPs), so go straight to the reset screen with the
      // phone prefilled instead of passing through verify-otp.
      router.push({ pathname: '/(auth)/reset-password', params: { phone } });
    } catch (error: any) {
      notice('Failed', error.message || 'Unable to send OTP');
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthScreen back>
      <AuthTitle
        title="Forgot password?"
        line="Enter the phone number on your Weyro account and we will text you a code."
      />
      <AuthField
        label="Phone"
        placeholder="+91 98765 43210"
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
        autoComplete="tel"
      />
      <AuthBottom>
        <AuthButton
          title={loading ? 'Sending…' : 'Send code'}
          onPress={() => void handleSendOtp()}
          disabled={loading}
          busy={loading}
        />
        <AuthFooter text="Remember your password?" link="Log in" onPress={() => router.push('/(auth)/login')} />
      </AuthBottom>
    </AuthScreen>
  );
}
