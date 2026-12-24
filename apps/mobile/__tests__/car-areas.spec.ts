/* global describe, it, expect */
/** The car picture on "Report damage": no affected-area answer may go missing from it. */
import { CAR_PARTS, splitAreas } from '../src/components/requests/wizard/carAreas';
import { SERVICE_CONFIGS } from '../src/components/requests/serviceRequestConfig';

const area = SERVICE_CONFIGS.REPAIR.fields.find((field) => field.key === 'affectedArea')!;
const options = area.options!;

describe('the car on Report damage', () => {
  it('is switched on for the affected area', () => {
    expect(area.display).toBe('car');
  });

  it('shows every option either on the car or in a box under it, never both', () => {
    const { parts, boxes } = splitAreas(options);
    const onCar = [...new Set(parts.map((part) => part.value))];
    const under = boxes.map((option) => option.value);
    expect([...onCar, ...under].sort()).toEqual(options.map((option) => option.value).sort());
    expect(under).toEqual(['Interior', 'Underside', 'Other']);
  });

  it('puts an option it has no shape for in a box, and drops a shape nobody can choose', () => {
    const { parts, boxes } = splitAreas([{ value: 'Roof', label: 'Roof' }, { value: 'Mirror', label: 'Mirror' }]);
    expect(parts.map((part) => part.value)).toEqual(['Roof']);
    expect(boxes).toEqual([{ value: 'Mirror', label: 'Mirror' }]);
  });

  it('shows one answer once to screen readers: repeats come after the first shape', () => {
    const { parts } = splitAreas(options);
    expect(parts.filter((part) => part.value === 'Fender').map((part) => part.repeat)).toEqual([false, true, true, true]);
    expect(parts.filter((part) => part.value === 'Door').map((part) => part.repeat)).toEqual([false, true]);
  });

  it('keeps every shape inside the drawing', () => {
    for (const { left, top, width, height } of CAR_PARTS) {
      expect(left >= 0 && top >= 0 && left + width <= 334 && top + height <= 388).toBe(true);
    }
  });
});
