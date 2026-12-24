import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { fontFamily, palette, spacing } from '@/theme';
import { addDaysISO, chipValues, prettyDate, toggleChip, type FieldConfig } from '../serviceRequestConfig';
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

const QUICK_DATES = [
  { label: 'Today', days: 0 },
  { label: 'Tomorrow', days: 1 },
  { label: 'In 3 days', days: 3 },
  { label: 'Next week', days: 7 },
];

/** Any step 1 question of a request form: choices as boxes (or the car), anything else as a white text box. */
export function BoxField({ field, value, error, onChange }: {
  field: FieldConfig;
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  const [focused, setFocused] = useState(false);
  const { options } = field;
  const isDate = field.type === 'date';
  const multiline = field.type === 'textarea';
  const name = isDate ? `${field.label}, enter a date` : field.label;
  return (
    <Question label={field.label} required={field.required} error={error}>
      {options && field.display === 'car' ? (
        <CarAreaPicker options={options} value={value} onChange={onChange} />
      ) : options ? (
        <OptionBoxes
          options={options}
          value={field.multiple ? chipValues(value) : value}
          onChange={(next) => onChange(field.multiple ? toggleChip(field, value, next) : next)}
          // A few long answers go two per row, so most stay on one line.
          perRow={options.length < 5 && options.some(({ label }) => label.length > 8) ? 2 : 3}
        />
      ) : (
        <>
          {isDate && field.future ? (
            <OptionBoxes
              options={QUICK_DATES.map(({ label, days }) => ({ label, value: addDaysISO(days) }))}
              value={value}
              onChange={onChange}
              perRow={2}
            />
          ) : null}
          {isDate && value ? <Text style={shared.dateSummary}>Selected: {prettyDate(value)}</Text> : null}
          {isDate ? <Text style={shared.help}>Or enter a date</Text> : null}
          <TextInput
            accessibilityLabel={field.required ? `${name}, required` : name}
            value={value}
            onChangeText={onChange}
            placeholder={isDate ? 'YYYY-MM-DD' : field.placeholder}
            placeholderTextColor={palette.textMuted}
            maxLength={field.maxLength}
            multiline={multiline}
            keyboardType={field.type === 'number' ? 'number-pad' : 'default'}
            autoCapitalize={field.type === 'number' || isDate ? 'none' : 'sentences'}
            autoCorrect={isDate ? false : undefined}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            style={[styles.box, multiline && styles.tall, focused && styles.focused, error ? styles.wrong : null]}
          />
        </>
      )}
      {field.help ? <Text style={shared.help}>{field.help}</Text> : null}
    </Question>
  );
}

const styles = StyleSheet.create({
  box: {
    minHeight: 54,
    paddingHorizontal: spacing.lg,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: palette.borderStrong,
    backgroundColor: palette.surface,
    fontFamily,
    fontSize: 16,
    color: palette.textPrimary,
  },
  tall: { minHeight: 104, lineHeight: 22, textAlignVertical: 'top' },
  focused: { borderColor: palette.accent },
  wrong: { borderColor: palette.danger },
});
