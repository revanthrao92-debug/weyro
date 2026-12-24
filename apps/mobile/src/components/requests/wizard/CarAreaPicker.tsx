import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { fontFamilyMedium, palette, spacing } from '@/theme';
import type { FieldOption } from '../serviceRequestConfig';
import { CAR_HEIGHT, CAR_WIDTH, splitAreas } from './carAreas';
import { OptionBoxes } from './OptionBoxes';
import { PAGE_SIDE, styles as shared } from './wizardStyles';

/** Behind the fenders, one at each corner. */
const WHEELS = [
  { left: 24, top: 66 },
  { left: 292, top: 66 },
  { left: 24, top: 278 },
  { left: 292, top: 278 },
];

/** "Affected area" as a car seen from above; what isn't on a car is in boxes under it. */
export function CarAreaPicker({ options, value, onChange }: {
  options: FieldOption[];
  value: string;
  onChange: (value: string) => void;
}) {
  const { width, fontScale } = useWindowDimensions();
  // The words no longer fit the shapes.
  if (fontScale > 1.3) return <OptionBoxes options={options} value={value} onChange={onChange} perRow={2} />;

  const { parts, boxes } = splitAreas(options);
  const scale = Math.min(width - PAGE_SIDE * 2, 420) / CAR_WIDTH;
  const place = (shape: { left: number; top: number; width: number; height: number }) => ({
    left: shape.left * scale,
    top: shape.top * scale,
    width: shape.width * scale,
    height: shape.height * scale,
  });
  return (
    <>
      <Text style={shared.help}>Tap the damaged part. Front is at the top.</Text>
      <View style={[styles.car, { width: CAR_WIDTH * scale, height: CAR_HEIGHT * scale }]}>
        {WHEELS.map((wheel) => (
          <View key={`${wheel.left}-${wheel.top}`} style={[styles.wheel, place({ ...wheel, width: 18, height: 52 })]} />
        ))}
        <View style={[styles.part, styles.boot, place({ left: 104, top: 272, width: 126, height: 64 })]} />
        {parts.map((part) => {
          const chosen = part.value === value;
          return (
            <Pressable
              key={`${part.left}-${part.top}`}
              accessibilityRole="button"
              accessibilityState={{ selected: chosen }}
              accessibilityLabel={part.label}
              accessible={!part.repeat}
              aria-hidden={part.repeat}
              onPress={() => onChange(part.value)}
              className="active:opacity-80"
              style={[
                styles.part,
                place(part),
                part.value === 'Front bumper' && { borderTopLeftRadius: 44 * scale, borderTopRightRadius: 44 * scale },
                part.value === 'Rear bumper' && { borderBottomLeftRadius: 36 * scale, borderBottomRightRadius: 36 * scale },
                chosen && styles.chosen,
              ]}
            >
              <Text
                style={[styles.text, { fontSize: Math.max(11, Math.min(14, 13 * scale)) }, chosen && styles.textChosen]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {part.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {boxes.length > 0 ? <OptionBoxes options={boxes} value={value} onChange={onChange} perRow={3} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  car: { alignSelf: 'center', marginVertical: spacing.xs },
  wheel: { position: 'absolute', borderRadius: 6, backgroundColor: palette.textPrimary },
  part: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    borderWidth: 2,
    borderColor: palette.borderStrong,
    backgroundColor: palette.surfaceAlt,
  },
  boot: { borderColor: palette.border, backgroundColor: palette.surface },
  chosen: { borderColor: palette.primaryButton, backgroundColor: palette.primaryButton },
  text: { fontFamily: fontFamilyMedium, fontWeight: '600', textAlign: 'center', color: palette.textPrimary },
  textChosen: { color: palette.onPrimaryButton },
});
