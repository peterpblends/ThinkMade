import { describe, expect, it } from 'vitest';
import { naturalText } from './natural';

describe('naturalText', () => {
  it('removes markdown emphasis, headings and bullet markers', () => {
    const raw = '## Why it matters\n\nHere is the **key** idea, and *why* it works:\n\n- Start small\n- Keep going\n* Review weekly\n\nWhat do you think?';
    expect(naturalText(raw)).toBe('Why it matters\n\nHere is the key idea, and why it works:\n\nStart small\nKeep going\nReview weekly\n\nWhat do you think?');
  });

  it('turns long dashes used as pauses into commas, and keeps ordinary hyphens', () => {
    expect(naturalText('Opportunity cost — the price you never see — matters.')).toBe('Opportunity cost, the price you never see, matters.');
    expect(naturalText('A real‑world, well-known example')).toBe('A real-world, well-known example');
    expect(naturalText('This is it - the moment.')).toBe('This is it, the moment.');
    expect(naturalText('Ages 10 - 12 and pages 3–5')).toBe('Ages 10 - 12 and pages 3–5');
  });

  it('keeps numbered steps and plain text exactly as they are', () => {
    const plain = "1. Pick one task.\n2. Do it first.\n\nThat's all.";
    expect(naturalText(plain)).toBe(plain);
    expect(naturalText("Don't overthink it, just start.")).toBe("Don't overthink it, just start.");
  });

  it('drops stray symbols, rules, code marks and fences', () => {
    expect(naturalText('Try this *\n\n---\n\nUse `pause` before **you** answer.')).toBe('Try this\n\nUse pause before you answer.');
    expect(naturalText('```\nnote\n```')).toBe('note');
  });

  it('leaves snake_case, multiplication and links readable', () => {
    expect(naturalText('Set max_value to 3 * 4.')).toBe('Set max_value to 3 * 4.');
    expect(naturalText('Read [the guide](https://example.com/guide) first.')).toBe('Read the guide (https://example.com/guide) first.');
  });
});
