import { useState } from 'react';
import { useRouter } from 'expo-router';
import {
  View,
  Text,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
} from 'react-native';
import {
  useVehicles,
  useCreateVehicle,
  useUpdateVehicle,
  useDeleteVehicle,
  type Vehicle,
} from '@/hooks/useProfile';
import {
  Input,
  PickerField,
  Button,
  ScreenContainer,
  Card,
  EmptyState,
  Skeleton,
  ButtonRow,
  Chip,
  BackButton,
  PressableScale,
  VehiclePhoto,
  PageHeader,
} from '@/components/ui';
import {
  palette,
  spacing,
  radii,
  typography,
} from '@/theme';
import { ChevronRight, Pencil, Trash2 } from 'lucide-react-native';
import { titleize as labelize } from '@/utils/format';
import { confirmAction, notice } from '@/lib/confirm';
import { CAR_MAKES, carYears, modelsFor } from '@/data/indianCars';

const YEARS = carYears();

const FUEL_TYPES = ['PETROL', 'DIESEL', 'ELECTRIC', 'HYBRID', 'CNG'];


export default function VehiclesScreen() {
  const router = useRouter();
  const { data, isLoading, refetch } = useVehicles();
  const createVehicle = useCreateVehicle();
  const updateVehicle = useUpdateVehicle();
  const deleteVehicle = useDeleteVehicle();

  const [showForm, setShowForm] = useState(false);
  /** The vehicle being edited; null while adding a new one. */
  const [editing, setEditing] = useState<Vehicle | null>(null);
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [year, setYear] = useState('');
  const [reg, setReg] = useState('');
  const [vin, setVin] = useState('');
  const [fuel, setFuel] = useState('PETROL');
  const [color, setColor] = useState('');
  const [saving, setSaving] = useState(false);

  const vehicles = data?.items ?? [];

  const openForm = (vehicle: Vehicle | null) => {
    setEditing(vehicle);
    setMake(vehicle?.make ?? '');
    setModel(vehicle?.model ?? '');
    setYear(vehicle ? String(vehicle.year) : '');
    setReg(vehicle?.registrationNumber ?? '');
    setVin(vehicle?.vinNumber ?? '');
    setFuel(vehicle?.fuelType ?? 'PETROL');
    setColor(vehicle?.color ?? '');
    setShowForm(true);
  };

  const handleSaveVehicle = async () => {
    if (!make || !model || !year || !reg) {
      notice('Error', 'Please fill in all required fields');
      return;
    }
    setSaving(true);
    try {
      const details = {
        make,
        model,
        year: parseInt(year, 10),
        registrationNumber: reg,
        fuelType: fuel,
      };
      if (editing) await updateVehicle.mutateAsync({ id: editing.id, ...details, vinNumber: vin.trim() || null, color: color.trim() || null });
      else await createVehicle.mutateAsync({ ...details, vinNumber: vin.trim() || undefined, color: color.trim() || undefined });
      setShowForm(false);
      await refetch();
    } catch (e: any) {
      notice('Failed', e.message || 'Unable to save vehicle');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteVehicle = async (id: string) => {
    const confirmed = await confirmAction('Delete Vehicle', 'Are you sure you want to remove this vehicle?', 'Delete');
    if (!confirmed) return;
    try {
      await deleteVehicle.mutateAsync(id);
      await refetch();
    } catch (e: any) {
      notice('Failed', e.message || 'Unable to delete vehicle');
    }
  };

  if (isLoading) {
    return (
      <ScreenContainer chrome="dark" safeBottom>
        <BackButton />
        <Skeleton width="55%" height={30} style={{ marginTop: spacing.md }} />
        {[0, 1, 2].map((i) => (
          <VehicleSkeleton key={i} />
        ))}
      </ScreenContainer>
    );
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.container}
    >
      <ScreenContainer chrome="dark" safeBottom>
        <PageHeader
          back
          title="Vehicles"
          subtitle={vehicles.length === 0 ? 'No vehicles saved' : `${vehicles.length} saved`}
          action={{ label: 'Add', accessibilityLabel: 'Add vehicle', onPress: () => openForm(null) }}
        />

        {vehicles.length === 0 ? (
          <EmptyState
            title="No vehicles saved"
            message="Add your first vehicle to get started."
            action={
              <Button title="Add vehicle" onPress={() => openForm(null)} />
            }
          />
        ) : (
          <FlatList
            data={vehicles}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.list}
            renderItem={({ item, index }) => (
              <VehicleItem
                item={item}
                divider={index > 0}
                onOpen={() => router.push(`/vehicles/${item.id}`)}
                onEdit={openForm}
                onDelete={handleDeleteVehicle}
              />
            )}
          />
        )}

        {showForm && (
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={styles.modalKeyboard}
          >
            <View style={styles.modalOverlay} />
            <ScrollView
              contentContainerStyle={styles.modalScroll}
              keyboardShouldPersistTaps="handled"
            >
              <Card style={styles.modalCard}>
                <Text style={styles.modalTitle}>{editing ? 'Edit vehicle' : 'Add vehicle'}</Text>
                <PickerField
                  label="Make"
                  title="Choose the make"
                  placeholder="e.g. Maruti Suzuki"
                  value={make}
                  options={CAR_MAKES}
                  onChange={(next) => {
                    // A new brand clears the model, so it can't end up "Hyundai Swift".
                    if (next !== make) setModel('');
                    setMake(next);
                  }}
                />
                <PickerField
                  label="Model"
                  title={make ? `Choose the ${make} model` : 'Choose the model'}
                  placeholder="e.g. Swift"
                  value={model}
                  options={modelsFor(make)}
                  onChange={setModel}
                />
                <PickerField
                  label="Year"
                  title="Choose the year"
                  placeholder="e.g. 2021"
                  value={year}
                  options={YEARS}
                  onChange={setYear}
                  keyboardType="number-pad"
                  maxLength={4}
                />
                <Input
                  label="Registration Number"
                  placeholder="e.g. KA01AB1234"
                  value={reg}
                  onChangeText={setReg}
                  autoCapitalize="characters"
                />
                <Input
                  label="VIN Number (optional)"
                  placeholder="VIN"
                  value={vin}
                  onChangeText={setVin}
                />
                <View style={styles.labelRow}>
                  <Text style={styles.label}>Fuel Type</Text>
                </View>
                <View style={styles.fuelSelector}>
                  {FUEL_TYPES.map((f) => (
                    <Chip
                      key={f}
                      label={labelize(f)}
                      selected={fuel === f}
                      onPress={() => setFuel(f as any)}
                    />
                  ))}
                </View>
                <Input
                  label="Color (optional)"
                  placeholder="Color"
                  value={color}
                  onChangeText={setColor}
                />
                <ButtonRow vertical>
                  <Button
                    title="Cancel"
                    variant="secondary"
                    onPress={() => setShowForm(false)}
                  />
                  <Button
                    title={editing ? 'Save changes' : 'Add vehicle'}
                    disabled={saving}
                    loading={saving}
                    onPress={handleSaveVehicle}
                  />
                </ButtonRow>
              </Card>
            </ScrollView>
          </KeyboardAvoidingView>
        )}
      </ScreenContainer>
    </KeyboardAvoidingView>
  );
}

function VehicleSkeleton() {
  return (
    <View style={styles.skeletonItem}>
      <Skeleton width="45%" height={18} />
      <Skeleton width="100%" height={14} style={{ marginTop: spacing.sm }} />
      <Skeleton width="60%" height={12} style={{ marginTop: spacing.xs }} />
    </View>
  );
}

function VehicleItem({
  item,
  divider,
  onOpen,
  onEdit,
  onDelete,
}: {
  item: Vehicle;
  divider: boolean;
  onOpen: () => void;
  onEdit: (vehicle: Vehicle) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <View style={[styles.item, divider && styles.itemDivider]}>
      <PressableScale
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={`${item.make} ${item.model}, ${item.registrationNumber}`}
        scaleTo={0.99}
        style={styles.itemMain}
      >
        <VehiclePhoto make={item.make} model={item.model} style={styles.thumb} />
        <View style={styles.itemContent}>
          <Text style={styles.itemTitle} numberOfLines={1}>
            {item.make} {item.model}
          </Text>
          <Text style={styles.itemReg}>{item.registrationNumber}</Text>
          <Text style={styles.itemMeta}>
            {item.year} · {labelize(item.fuelType)}
            {item.color ? ` · ${item.color}` : ''}
          </Text>
        </View>
        <ChevronRight size={16} color={palette.textMuted} strokeWidth={2} />
      </PressableScale>
      <PressableScale
        onPress={() => onEdit(item)}
        accessibilityRole="button"
        accessibilityLabel={`Edit ${item.make} ${item.model}`}
        scaleTo={0.9}
        style={styles.iconButton}
      >
        <Pencil size={16} color={palette.textMuted} strokeWidth={1.7} />
      </PressableScale>
      <PressableScale
        onPress={() => onDelete(item.id)}
        accessibilityRole="button"
        accessibilityLabel={`Remove ${item.make} ${item.model}`}
        scaleTo={0.9}
        style={styles.iconButton}
      >
        <Trash2 size={16} color={palette.textMuted} strokeWidth={1.7} />
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: palette.canvas },
  list: { paddingBottom: spacing.xxl },
  skeletonItem: { marginBottom: spacing.md },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.border,
  },
  itemMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  itemDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
  thumb: {
    width: 72,
    height: 48,
    backgroundColor: palette.surfaceAlt,
  },
  itemContent: { flex: 1 },
  itemTitle: { ...typography.bodyMedium, color: palette.textPrimary },
  itemReg: {
    fontSize: 12,
    color: palette.textSecondary,
    marginTop: 3,
  },
  itemMeta: { ...typography.label, color: palette.textMuted, marginTop: 2 },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalKeyboard: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: palette.overlay,
  },
  modalOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: palette.overlay,
  },
  modalScroll: {
    padding: spacing.lg,
    paddingTop: spacing.xxl,
    paddingBottom: spacing.xxl,
  },
  modalCard: {
    backgroundColor: palette.surface,
    borderRadius: radii.lg,
    padding: spacing.lg,
    width: '100%',
    maxWidth: 400,
  },
  modalTitle: { ...typography.heading, color: palette.textPrimary },
  labelRow: { marginBottom: spacing.sm },
  label: {
    ...typography.captionMedium,
    color: palette.textSecondary,
    marginBottom: spacing.xs,
  },
  fuelSelector: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
});
