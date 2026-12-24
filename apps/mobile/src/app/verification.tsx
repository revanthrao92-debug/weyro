import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AuthBottom, AuthButton, AuthScreen, AuthTitle, authText } from '@/components/AuthForm';
import { ErrorState } from '@/components/ui';
import { SUPPORT_EMAIL, SUPPORT_WHATSAPP } from '@/config/contact';
import { useProviderProfile } from '@/hooks/useProfile';
import { notice } from '@/lib/confirm';
import { documentsWhatsAppUrl } from '@/lib/documents-whatsapp';
import { palette, spacing } from '@/theme';
import { formatPhone } from '@/utils/format';

const WHAT_TO_SEND = [
  { name: 'Business registration', detail: 'GST certificate, shop licence or Udyam certificate' },
  { name: 'Owner ID', detail: 'A government photo ID. If you send Aadhaar, use a masked copy.' },
];

/**
 * Providers send their documents on WhatsApp (user, 24 Dec 2026); the admin approves in the app. The
 * upload endpoint and useSubmitVerificationDocuments stay, unused, so uploading can come back.
 */
export default function VerificationDocumentsScreen() {
  const router = useRouter();
  const isNew = useLocalSearchParams<{ new?: string }>().new === '1';
  const profile = useProviderProfile();

  // Always the latest status, never a saved one: an alert may just have said it changed.
  if (!profile.isFetchedAfterMount || (profile.isError && profile.isFetching)) {
    return (
      <AuthScreen back={!isNew}>
        <ActivityIndicator style={styles.loading} color={palette.accent} accessibilityLabel="Loading" />
        {isNew ? <AuthBottom>{later()}</AuthBottom> : null}
      </AuthScreen>
    );
  }
  if (profile.isError || !profile.data) {
    return (
      <AuthScreen back={!isNew}>
        <ErrorState
          title="Could not load your account"
          message="Check your connection and try again."
          onRetry={() => void profile.refetch()}
        />
        {isNew ? <AuthBottom>{later()}</AuthBottom> : null}
      </AuthScreen>
    );
  }

  const { verificationStatus: status, businessName, ownerName, phone, accountPhone } = profile.data;

  if (status === 'VERIFIED') {
    return (
      <AuthScreen back>
        <AuthTitle title="Your business is approved." line="There is nothing more to send." />
      </AuthScreen>
    );
  }
  if (status === 'SUSPENDED') {
    return (
      <AuthScreen back>
        <AuthTitle title="Your account is suspended." line="Contact Weyro support." />
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`Email ${SUPPORT_EMAIL}`}
          onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`)}
          style={styles.email}
        >
          <Text style={authText.link}>{SUPPORT_EMAIL}</Text>
        </Pressable>
      </AuthScreen>
    );
  }

  async function openWhatsApp() {
    try {
      await Linking.openURL(documentsWhatsAppUrl({ businessName, ownerName, phone: accountPhone ?? phone }));
    } catch {
      notice(`Could not open WhatsApp. Send your documents to ${formatPhone(SUPPORT_WHATSAPP)}.`);
    }
  }

  function later() {
    return (
      <View style={styles.later}>
        <AuthButton
          outlined
          title="Do this later"
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/(app)'))}
        />
      </View>
    );
  }

  return (
    <AuthScreen back={!isNew}>
      {status === 'REJECTED' ? (
        <AuthTitle
          title="Your documents were not approved"
          line="Send new ones on WhatsApp and we will check again."
        />
      ) : (
        <AuthTitle
          title={isNew ? 'Account created. One step left.' : 'Send your documents'}
          line="Send us two documents on WhatsApp. You can take work once we approve your business."
        />
      )}

      <Text style={[authText.label, styles.listTitle]} accessibilityRole="header">
        What to send
      </Text>
      {WHAT_TO_SEND.map(({ name, detail }, index) => (
        <View key={name} style={[styles.item, index > 0 && styles.itemLine]}>
          <Text style={authText.label}>{name}</Text>
          <Text style={[authText.help, styles.itemDetail]}>{detail}</Text>
        </View>
      ))}

      <View style={styles.tip}>
        <Text style={styles.tipText}>
          Send them from the phone number you signed up with, so we can match your account.
        </Text>
      </View>

      <AuthBottom>
        <AuthButton title="Send on WhatsApp" onPress={() => void openWhatsApp()} />
        {isNew ? later() : null}
      </AuthBottom>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  loading: { marginTop: spacing.xxl },
  email: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', marginTop: spacing.sm },
  listTitle: { marginTop: spacing.xl, color: palette.textMuted },
  item: { paddingVertical: spacing.lg },
  itemLine: { borderTopWidth: 1, borderTopColor: palette.border },
  itemDetail: { marginTop: 2 },
  tip: { marginTop: spacing.sm, padding: spacing.lg, borderRadius: 14, backgroundColor: palette.accentSoftBg },
  tipText: { ...authText.help, color: palette.textPrimary },
  later: { marginTop: spacing.md },
});
