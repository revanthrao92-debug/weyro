import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { fontFamily, palette, spacing } from '@/theme';
import type { FieldConfig } from '../serviceRequestConfig';
import { CarAreaPicker } from './CarAreaPicker';
import { OptionBoxes } from './OptionBoxes';
import { styles as shared } from './wizardStyles';

/** One question of a request: bold label, the answer, then what is wrong with it. */
export function Question({ label, required, error, children }: {
  label: string;
  required?: boolean;
  error?: string;
  children: ReactNode;
}) {
  return (
    <View style={shared.question}>
      <Text style={shared.questionLabel}>
        {label}
        {required ? <Text style={shared.required}> *</Text> : null}
      </Text>
      {children}
      {error ? <Text style={shared.error} accessibilityLiveRegion="polite">{error}</Text> : null}
    </View>
  );
}

/**
 * A field in the rounded look: one choice as boxes (or the car), or a white text box. Covers what "Report
 * damage" uses; several choices, help text, numbers and dates are still only in FieldBlock.
 */
export function BoxField({ field, value, error, onChange }: {
  field: FieldConfig;
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  const [focused, setFocused] = useState(false);
  const { options } = field;
  return (
    <Question label={field.label} required={field.required} error={error}>
      {options && field.display === 'car' ? (
        <CarAreaPicker options={options} value={value} onChange={onChange} />
      ) : options ? (
        <OptionBoxes options={options} value={value} onChange={onChange} perRow={options.length === 2 ? 2 : 3} />
      ) : (
        <TextInput
          accessibilityLabel={field.required ? `${field.label}, required` : field.label}
          value={value}
          onChangeText={onChange}
          placeholder={field.placeholder}
          placeholderTextColor={palette.textMuted}
          maxLength={field.maxLength}
          multiline
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={[styles.box, focused && styles.focused, error ? styles.wrong : null]}
        />
      )}
    </Question>
  );
}

const styles = StyleSheet.create({
  box: {
    minHeight: 104,
    paddingHorizontal: spacing.lg,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: palette.borderStrong,
    backgroundColor: palette.surface,
    fontFamily,
    fontSize: 16,
    lineHeight: 22,
    textAlignVertical: 'top',
    color: palette.textPrimary,
  },
  focused: { borderColor: palette.accent },
  wrong: { borderColor: palette.danger },
});
