import { describe, expect, it } from 'vitest';
import {
  builtInPrompt,
  MAX_PROMPT_LENGTH,
  promptInputSchema,
  promptOfTheDay,
  PROMPT_TOPICS,
  promptsOnTopic,
  shufflePrompts,
  utcDay,
  WRITING_PROMPTS,
} from './prompts';

describe('the built-in prompts', () => {
  it('has at least sixty, each with a unique id, a known topic and a sensible length', () => {
    expect(WRITING_PROMPTS.length).toBeGreaterThanOrEqual(60);
    expect(new Set(WRITING_PROMPTS.map((p) => p.id)).size).toBe(WRITING_PROMPTS.length);
    expect(new Set(WRITING_PROMPTS.map((p) => p.text)).size).toBe(WRITING_PROMPTS.length);
    for (const prompt of WRITING_PROMPTS) {
      expect(PROMPT_TOPICS).toContain(prompt.topic);
      expect(prompt.builtIn).toBe(true);
      expect(prompt.text.length).toBeGreaterThan(20);
      expect(prompt.text.length).toBeLessThanOrEqual(MAX_PROMPT_LENGTH);
      expect(prompt.id.startsWith(prompt.topic)).toBe(true);
    }
  });

  it('covers every topic, and finds a prompt by id', () => {
    for (const topic of PROMPT_TOPICS) {
      expect(promptsOnTopic(WRITING_PROMPTS, topic).length).toBeGreaterThanOrEqual(5);
    }
    expect(promptsOnTopic(WRITING_PROMPTS, null)).toHaveLength(WRITING_PROMPTS.length);
    expect(builtInPrompt('places-01')?.topic).toBe('places');
    expect(builtInPrompt('nope')).toBeUndefined();
  });
});

describe('the prompt of the day', () => {
  it('depends on the date alone, so it is the same every time and for everyone', () => {
    expect(promptOfTheDay('2027-01-01')).toBe(promptOfTheDay('2027-01-01'));
    expect(utcDay(new Date('2027-01-01T00:00:01Z'))).toBe('2027-01-01');
    expect(utcDay(new Date('2027-01-01T23:59:59Z'))).toBe('2027-01-01');
  });

  it('changes from day to day and is spread over the list', () => {
    const picked = new Set<string>();
    for (let day = 1; day <= 120; day++) {
      const date = new Date(Date.UTC(2027, 0, day)).toISOString().slice(0, 10);
      picked.add(promptOfTheDay(date).id);
    }
    // 120 days over about 70 prompts: well spread, not stuck on a few.
    expect(picked.size).toBeGreaterThan(40);
    expect(promptOfTheDay('2027-01-01').id).not.toBe(promptOfTheDay('2027-01-02').id);
  });
});

describe('shuffling and writing prompts', () => {
  it('shuffles a copy without losing or repeating anything, and leaves the original', () => {
    const original = WRITING_PROMPTS.map((p) => p.id);
    let n = 0;
    const random = () => ((n += 0.137) % 1) as number;
    const shuffled = shufflePrompts(WRITING_PROMPTS, random);
    expect(shuffled.map((p) => p.id).sort()).toEqual([...original].sort());
    expect(shuffled.map((p) => p.id)).not.toEqual(original);
    expect(WRITING_PROMPTS.map((p) => p.id)).toEqual(original);
  });

  it('checks a prompt an administrator writes', () => {
    expect(
      promptInputSchema.safeParse({ topic: 'magic', text: 'What does a spell cost?' }).success,
    ).toBe(true);
    expect(promptInputSchema.safeParse({ topic: 'magic', text: 'Short' }).success).toBe(false);
    expect(
      promptInputSchema.safeParse({ topic: 'dragons', text: 'What does a spell cost?' }).success,
    ).toBe(false);
    expect(
      promptInputSchema.safeParse({ topic: 'magic', text: 'x'.repeat(MAX_PROMPT_LENGTH + 1) })
        .success,
    ).toBe(false);
  });
});
