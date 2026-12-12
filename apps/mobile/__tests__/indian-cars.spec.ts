import { CAR_MAKES, INDIAN_CARS, carYears, findMake, modelsFor } from '@/data/indianCars';

describe('Indian car list (make/model/year pickers)', () => {
  it('puts the most common brands first, then the rest A–Z, each once', () => {
    expect(CAR_MAKES.slice(0, 4)).toEqual(['Maruti Suzuki', 'Hyundai', 'Tata', 'Mahindra']);
    expect(new Set(CAR_MAKES).size).toBe(CAR_MAKES.length);
    expect(CAR_MAKES).toHaveLength(Object.keys(INDIAN_CARS).length);
    const rest = CAR_MAKES.slice(7);
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b)));
  });

  it('every brand has models and no model is listed twice for a brand', () => {
    for (const [make, models] of Object.entries(INDIAN_CARS)) {
      expect(models.length).toBeGreaterThan(0);
      expect(new Set(models).size).toBe(models.length);
      expect(make.trim()).toBe(make);
    }
  });

  it('finds a brand however it was typed, and returns its models', () => {
    expect(findMake('maruti')).toBe('Maruti Suzuki');
    expect(findMake('  HYUNDAI ')).toBe('Hyundai');
    expect(findMake('Mercedes')).toBe('Mercedes-Benz');
    expect(modelsFor('maruti')).toContain('Swift');
    expect(modelsFor('Tesla')).toEqual([]); // not listed: the model is typed by hand
    expect(modelsFor('')).toEqual([]);
  });

  it('years run from next year down to 1980 (what the request form accepts)', () => {
    const years = carYears(new Date('2026-12-01T00:00:00Z'));
    expect(years[0]).toBe('2027');
    expect(years[years.length - 1]).toBe('1980');
    expect(years).toHaveLength(2027 - 1980 + 1);
  });
});
