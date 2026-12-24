import type { FieldOption } from '../serviceRequestConfig';

/** The drawing everything below is measured on; the screen scales it to its width. */
export const CAR_WIDTH = 334;
export const CAR_HEIGHT = 388;

type Shape = { value: string; left: number; top: number; width: number; height: number };
/** `repeat`: another shape of an answer already on the car (four fenders are one "Fender"). */
export type CarPart = Shape & { label: string; repeat: boolean };

/** A car from above, front at the top. Values are the "Affected area" options. */
export const CAR_PARTS: Shape[] = [
  { value: 'Front bumper', left: 38, top: 0, width: 258, height: 48 },
  { value: 'Fender', left: 38, top: 52, width: 62, height: 80 },
  { value: 'Bonnet', left: 104, top: 52, width: 126, height: 80 },
  { value: 'Fender', left: 234, top: 52, width: 62, height: 80 },
  { value: 'Door', left: 38, top: 136, width: 62, height: 132 },
  { value: 'Windscreen', left: 104, top: 136, width: 126, height: 46 },
  { value: 'Door', left: 234, top: 136, width: 62, height: 132 },
  { value: 'Roof', left: 104, top: 186, width: 126, height: 82 },
  { value: 'Fender', left: 38, top: 272, width: 62, height: 64 },
  { value: 'Fender', left: 234, top: 272, width: 62, height: 64 },
  { value: 'Rear bumper', left: 38, top: 340, width: 258, height: 48 },
];

/** The options that have a shape, and the rest, so an option without a shape is never lost. */
export function splitAreas(options: FieldOption[]): { parts: CarPart[]; boxes: FieldOption[] } {
  const parts = CAR_PARTS.flatMap((shape, index) => {
    const option = options.find(({ value }) => value === shape.value);
    if (!option) return [];
    const repeat = CAR_PARTS.findIndex(({ value }) => value === shape.value) < index;
    return [{ ...shape, label: option.label, repeat }];
  });
  return { parts, boxes: options.filter(({ value }) => !parts.some((part) => part.value === value)) };
}
