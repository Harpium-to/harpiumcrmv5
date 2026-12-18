import { describe, expect, it } from 'vitest';

import { esperaCurta, horaCurta } from './hora-curta';

// Thursday 17 Dec 2026, 15:00 local time.
const now = new Date(2026, 11, 17, 15, 0);
const at = (y: number, m: number, d: number, h = 10, min = 0) => new Date(y, m, d, h, min).toISOString();

describe('horaCurta', () => {
  it('shows the clock for today', () => {
    expect(horaCurta(at(2026, 11, 17, 9, 5), now)).toBe('09:05');
  });
  it('says ontem for yesterday, even late at night', () => {
    expect(horaCurta(at(2026, 11, 16, 23, 59), now)).toBe('ontem');
  });
  it('names the weekday inside the last week', () => {
    expect(horaCurta(at(2026, 11, 14), now)).toBe('seg');
    expect(horaCurta(at(2026, 11, 11), now)).toBe('sex');
  });
  it('falls back to the date after a week', () => {
    expect(horaCurta(at(2026, 11, 10), now)).toBe('10/12');
  });
  it('adds the year when it is another year', () => {
    expect(horaCurta(at(2025, 10, 3), now)).toBe('03/11/25');
  });
  it('is empty without a date', () => {
    expect(horaCurta(null, now)).toBe('');
    expect(horaCurta('nope', now)).toBe('');
  });
});

describe('esperaCurta', () => {
  it('keeps one unit', () => {
    expect(esperaCurta(0)).toBe('agora');
    expect(esperaCurta(12)).toBe('12 min');
    expect(esperaCurta(6 * 60 + 4)).toBe('6 h');
    expect(esperaCurta(26 * 60)).toBe('1 d');
    expect(esperaCurta(3 * 24 * 60)).toBe('3 d');
  });
});
