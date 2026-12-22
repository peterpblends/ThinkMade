import { describe, expect, it } from 'vitest';
import { numberWords, ordinalWords, speakNumbers, yearWords } from './numbers';
import { toSpeechText } from './speech-text';

describe('numbers for speech', () => {
  it('says whole numbers, years and ordinals the way people do', () => {
    expect(numberWords(0)).toBe('zero');
    expect(numberWords(42)).toBe('forty-two');
    expect(numberWords(1200)).toBe('one thousand two hundred');
    expect(numberWords(3_000_005)).toBe('three million five');
    expect(yearWords(1975)).toBe('nineteen seventy-five');
    expect(yearWords(2008)).toBe('two thousand eight');
    expect(yearWords(2015)).toBe('twenty fifteen');
    expect(yearWords(1900)).toBe('nineteen hundred');
    expect(yearWords(1905)).toBe('nineteen oh five');
    expect(ordinalWords(1)).toBe('first');
    expect(ordinalWords(22)).toBe('twenty-second');
    expect(ordinalWords(40)).toBe('fortieth');
    expect(ordinalWords(103)).toBe('one hundred third');
  });

  it('spells out numbers in a line: money, ranges, decades, percentages and plain counts', () => {
    expect(speakNumbers("It's 1975, in a Kodak lab.")).toBe("It's nineteen seventy-five, in a Kodak lab.");
    expect(speakNumbers('They raised $4.5 million in 2021.')).toBe('They raised four point five million dollars in twenty twenty-one.');
    expect(speakNumbers('A coffee is $3.50 and a bagel £2.')).toBe('A coffee is three dollars and fifty cents and a bagel two pounds.');
    expect(speakNumbers('Give it 3-5 weeks.')).toBe('Give it three to five weeks.');
    expect(speakNumbers('Back in the 1990s, 1,200 people signed up.')).toBe('Back in the nineteen nineties, one thousand two hundred people signed up.');
    expect(speakNumbers('She came 2nd out of 40.')).toBe('She came second out of forty.');
    expect(speakNumbers('It grew 3.5 times.')).toBe('It grew three point five times.');
  });

  it('leaves times, versions and codes alone', () => {
    expect(speakNumbers('We meet at 9:30.')).toBe('We meet at 9:30.');
    expect(speakNumbers('Version 2.0.1 shipped.')).toBe('Version 2.0.1 shipped.');
    expect(speakNumbers('Flight BA2490 left.')).toBe('Flight BA2490 left.');
  });

  it('keeps hesitations for an engine that performs them, and makes them commas for the others', () => {
    expect(toSpeechText("It's not that— well... it's more that.", 'en', { keepCues: true })).toBe("It's not that— well... it's more that.");
    expect(toSpeechText("It's not that— well... it's more that.")).toBe("It's not that, well, it's more that.");
  });

  it('is applied to English speech only, and never touches a performed cue', () => {
    expect(toSpeechText('Two of them. [laughs] Then 3 more.', 'en', { keepCues: true })).toBe('Two of them. [laughs] Then three more.');
    expect(toSpeechText('About 40% of teams, since 1975.')).toBe('About forty percent of teams, since nineteen seventy-five.');
    expect(toSpeechText('Unos 40 equipos.', 'es')).toBe('Unos 40 equipos.');
  });
});
