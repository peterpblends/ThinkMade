import { describe, expect, it } from 'vitest';
import { rateLimitDelay } from './pipeline';

describe('rateLimitDelay: wait only as long as the AI providers need', () => {
  it('waits for the soonest provider to be free again, however many limits came before', () => {
    // Gemini back in a minute: about two minutes, not the 30 minutes earlier limits had grown the wait to.
    expect(rateLimitDelay(9, 121)).toBe(121);
    expect(rateLimitDelay(1, 5)).toBe(60);
    expect(rateLimitDelay(1, 10 * 3600)).toBe(21_600);
  });

  it('doubles from a minute up to half an hour when no provider said when it is free', () => {
    expect([1, 2, 3, 6, 12].map((n) => rateLimitDelay(n, 0))).toEqual([60, 120, 240, 1800, 1800]);
  });
});
