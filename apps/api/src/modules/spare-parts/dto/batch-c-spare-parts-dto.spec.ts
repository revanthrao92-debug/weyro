import { createSparePartSchema, updateSparePartSchema } from './spare-parts.dto';

/** Audit #35: compatibleMakes/compatibleModels must be bounded in count and string length. */
describe('spare-part listing array bounds (audit #35)', () => {
  const base = { name: 'Brake pads', partNumber: 'BP-001', price: 1500 };

  it('accepts 100 makes of 50 characters', () => {
    const parsed = createSparePartSchema.safeParse({
      ...base,
      compatibleMakes: Array.from({ length: 100 }, (_, i) => `m${i}`.padEnd(50, 'x')),
      compatibleModels: Array.from({ length: 100 }, (_, i) => `model-${i}`),
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects more than 100 compatibleMakes', () => {
    const parsed = createSparePartSchema.safeParse({
      ...base,
      compatibleMakes: Array.from({ length: 101 }, (_, i) => `make-${i}`),
    });
    expect(parsed.success).toBe(false);
  });

  it('rejects more than 100 compatibleModels', () => {
    const parsed = createSparePartSchema.safeParse({
      ...base,
      compatibleModels: Array.from({ length: 101 }, (_, i) => `model-${i}`),
    });
    expect(parsed.success).toBe(false);
  });

  it('rejects a 51-character entry', () => {
    const parsed = createSparePartSchema.safeParse({
      ...base,
      compatibleMakes: ['x'.repeat(51)],
    });
    expect(parsed.success).toBe(false);
  });

  it('the update schema inherits the same bounds', () => {
    expect(
      updateSparePartSchema.safeParse({
        compatibleModels: Array.from({ length: 101 }, (_, i) => `model-${i}`),
      }).success,
    ).toBe(false);
  });
});
