import { describe, expect, it } from 'vitest';
import { formatClock, formatDuration, formatPlays } from './format';

describe('format', () => {
  it('formats durations for lists', () => {
    expect(formatDuration(754)).toBe('13 min');
    expect(formatDuration(20)).toBe('1 min');
    expect(formatDuration(3900)).toBe('1 hr 5 min');
    expect(formatDuration(null)).toBe('');
  });
  it('formats a player clock', () => {
    expect(formatClock(65)).toBe('1:05');
    expect(formatClock(3725)).toBe('1:02:05');
  });
});

describe('formatPlays', () => {
  it('reads naturally at every size', () => {
    expect(formatPlays(0)).toBe('No plays yet');
    expect(formatPlays(undefined)).toBe('No plays yet');
    expect(formatPlays(1)).toBe('1 play');
    expect(formatPlays(12)).toBe('12 plays');
    expect(formatPlays(1534)).toBe('1.5K plays');
    expect(formatPlays(25_000)).toBe('25K plays');
    expect(formatPlays(150_400)).toBe('150K plays');
    expect(formatPlays(2_300_000)).toBe('2.3M plays');
  });
});
