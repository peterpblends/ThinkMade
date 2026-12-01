import { describe, expect, it } from 'vitest';
import { spokenStyle } from './spoken';

describe('spoken English', () => {
  it('runs words together the way people say them', () => {
    expect(spokenStyle('It is not easy, and I am not sure we are ready.')).toBe("It's not easy, and I'm not sure we're ready.");
    expect(spokenStyle('You do not have to. They cannot see it. She will not wait.')).toBe("You don't have to. They can't see it. She won't wait.");
    expect(spokenStyle('There is a reason. Let us look. I have never seen it.')).toBe("There's a reason. Let's look. I've never seen it.");
    expect(spokenStyle('What is the point? That is a fair question.')).toBe("What's the point? That's a fair question.");
  });

  it('leaves a word that ends a sentence, and anything quoted, as written', () => {
    expect(spokenStyle("That's what it is.")).toBe("That's what it is.");
    expect(spokenStyle('I know who you are.')).toBe('I know who you are.');
    expect(spokenStyle('I have a question.')).toBe('I have a question.');
    expect(spokenStyle('Ruth said, "Where you go I will go," and she meant it.')).toBe('Ruth said, "Where you go I will go," and she meant it.');
    expect(spokenStyle('He wrote, “It is not good that the man should be alone.”')).toBe('He wrote, “It is not good that the man should be alone.”');
  });

  it('swaps essay connectors at the start of a sentence for the words people use', () => {
    expect(spokenStyle('Ruth stayed. Furthermore, she worked the fields. However, nobody noticed.')).toBe('Ruth stayed. And she worked the fields. But nobody noticed.');
    expect(spokenStyle('Therefore, patience matters. Indeed, it is everything.')).toBe("So patience matters. It's everything.");
    expect(spokenStyle('The answer, however, is simple.')).toBe('The answer, however, is simple.');
  });
});

describe('everyday words', () => {
  it('says the plain word', () => {
    expect(spokenStyle('In order to utilize it prior to Sunday, we commence early.')).toBe('To use it before Sunday, we start early.');
  });
});
