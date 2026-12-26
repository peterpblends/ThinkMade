import { describe, expect, it } from 'vitest';
import { judgementSchema } from './stage-schemas';

const scores = { model: 4, thinking: 4, seeing: 4, doing: 4, flow: 4, accuracy: 4, sources: 4, repetition: 4 };

describe('judgementSchema', () => {
  it('shortens an over-long review instead of rejecting it, so the review is not paid for twice', () => {
    const j = judgementSchema.parse({ scores, problems: ['x'.repeat(900), 'short', ...Array.from({ length: 30 }, (_, i) => `p${i}`)], sectionsToRevise: Array.from({ length: 30 }, (_, i) => i + 1), revisionNotes: 'y'.repeat(5000) });
    expect(j.problems).toHaveLength(20);
    expect(j.problems[0]).toHaveLength(400);
    expect(j.problems[0]!.endsWith('…')).toBe(true);
    expect(j.problems[1]).toBe('short');
    expect(j.sectionsToRevise).toHaveLength(20);
    expect(j.revisionNotes).toHaveLength(2000);
    expect(j.scores.instructions).toBe(5);
  });
});
