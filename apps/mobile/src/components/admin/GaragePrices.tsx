import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  CAR_SIZE_LABELS,
  CAR_SIZES,
  JOB_TYPES,
  jobTypeById,
  MIN_GARAGE_PRICE_LISTS,
  PROVIDER_TYPE_CATEGORIES,
  type CarSize,
  type JobTypeId,
  type ProviderType,
} from '@weyro/api-contracts';
import { Button, Chip, Input, PressableScale } from '@/components/ui';
import { useDeleteGaragePrice, useGaragePrices, useSaveGaragePrice } from '@/hooks/useAdmin';
import { confirmAction, notice } from '@/lib/confirm';
import { formatRupees } from '@/utils/format';
import { palette, spacing, typography } from '@/theme';

/**
 * Price guide (docs/PRICE_SUGGESTIONS_PLAN.md): the admin enters a partner garage's OWN usual prices,
 * given during onboarding. With at least MIN_GARAGE_PRICE_LISTS garages for a job and car size,
 * customers see an estimate naming how many garages it comes from. Real numbers only.
 */
export function GaragePrices({ providerId, providerType }: { providerId: string; providerType: ProviderType }) {
  const categories: readonly string[] = PROVIDER_TYPE_CATEGORIES[providerType] ?? [];
  const jobs = JOB_TYPES.filter((j) => categories.includes(j.category));
  const prices = useGaragePrices(jobs.length ? providerId : undefined);
  const save = useSaveGaragePrice(providerId);
  const remove = useDeleteGaragePrice(providerId);
  const [jobType, setJobType] = useState<JobTypeId | null>(null);
  const [carSize, setCarSize] = useState<CarSize | null>(null);
  const [low, setLow] = useState('');
  const [high, setHigh] = useState('');

  if (jobs.length === 0) return null; // towing, roadside, parts dealers, drivers: no job prices

  const lowN = Number(low);
  const highN = Number(high);
  const valid = !!jobType && !!carSize && lowN > 0 && highN >= lowN;

  const onSave = async () => {
    if (!jobType || !carSize) return;
    try {
      await save.mutateAsync({ jobType, carSize, lowPrice: lowN, highPrice: highN });
      setLow('');
      setHigh('');
      notice('Saved', `This price counts toward the customer estimate once ${MIN_GARAGE_PRICE_LISTS} garages have one.`);
    } catch (e: any) {
      notice('Could not save this price', e?.message || 'Check your connection and try again.');
    }
  };

  const onRemove = async (id: string, label: string) => {
    if (!(await confirmAction('Remove this price?', label, 'Remove'))) return;
    try {
      await remove.mutateAsync(id);
    } catch (e: any) {
      notice('Could not remove this price', e?.message || 'Check your connection and try again.');
    }
  };

  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>Usual prices</Text>
      <Text style={styles.help}>
        {`The garage's own prices, asked during onboarding. Customers see an estimate for a job once ${MIN_GARAGE_PRICE_LISTS} garages have a price for it. Never enter a guess.`}
      </Text>

      {(prices.data ?? []).map((p) => {
        const label = `${jobTypeById(p.jobType)?.label ?? p.jobType}, ${CAR_SIZE_LABELS[p.carSize] ?? p.carSize}`;
        return (
          <View key={p.id} style={styles.priceRow}>
            <View style={styles.priceText}>
              <Text style={styles.priceJob}>{label}</Text>
              <Text style={styles.priceRange}>
                {formatRupees(p.lowPrice)} – {formatRupees(p.highPrice)}
              </Text>
            </View>
            <PressableScale
              onPress={() => void onRemove(p.id, label)}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${label}`}
              scaleTo={0.97}
            >
              <Text style={styles.remove}>Remove</Text>
            </PressableScale>
          </View>
        );
      })}
      {prices.data && prices.data.length === 0 ? <Text style={styles.help}>No prices yet.</Text> : null}

      <Text style={styles.label}>Job</Text>
      <View style={styles.choices}>
        {jobs.map((j) => (
          <Chip key={j.id} label={j.label} selected={jobType === j.id} onPress={() => setJobType(j.id)} />
        ))}
      </View>
      <Text style={styles.label}>Car size</Text>
      <View style={styles.choices}>
        {CAR_SIZES.map((size) => (
          <Chip key={size} label={CAR_SIZE_LABELS[size]} selected={carSize === size} onPress={() => setCarSize(size)} />
        ))}
      </View>
      <View style={styles.amounts}>
        <Input
          label="From (₹)"
          value={low}
          onChangeText={(v) => setLow(v.replace(/\D/g, ''))}
          keyboardType="number-pad"
          containerStyle={styles.amount}
        />
        <Input
          label="To (₹)"
          value={high}
          onChangeText={(v) => setHigh(v.replace(/\D/g, ''))}
          keyboardType="number-pad"
          error={low && high && highN < lowN ? 'Must be at least the "from" price' : undefined}
          containerStyle={styles.amount}
        />
      </View>
      <Button title="Save price" onPress={() => void onSave()} disabled={!valid || save.isPending} loading={save.isPending} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: spacing.lg, gap: spacing.xs },
  title: { ...typography.bodyMedium, color: palette.textPrimary },
  help: { ...typography.caption, color: palette.textSecondary },
  label: { ...typography.label, color: palette.textSecondary, marginTop: spacing.sm },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  priceRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.xs },
  priceText: { flex: 1 },
  priceJob: { ...typography.body, color: palette.textPrimary },
  priceRange: { ...typography.caption, color: palette.accent },
  remove: { ...typography.label, color: palette.danger },
  amounts: { flexDirection: 'row', gap: spacing.sm },
  amount: { flex: 1 },
});
