import { z } from 'zod';

/*
 * Writing prompts (M110): short questions and nudges for worldbuilding. The built-in list lives
 * here, read-only, and is the same for everyone. An administrator can add prompts of their own on
 * the server; those are stored, not listed here. "Prompt of the day" is picked from the built-in
 * list by the UTC date, so it is the same for every visitor and needs no storage.
 */

export const PROMPT_TOPICS = [
  'places',
  'people',
  'history',
  'magic',
  'culture',
  'conflict',
  'everyday',
] as const;
export type PromptTopic = (typeof PROMPT_TOPICS)[number];

export const PROMPT_TOPIC_LABELS: Record<PromptTopic, string> = {
  places: 'Places',
  people: 'People',
  history: 'History',
  magic: 'Magic and wonders',
  culture: 'Culture',
  conflict: 'Conflict',
  everyday: 'Everyday life',
};

export const MAX_PROMPT_LENGTH = 300;
export const MIN_PROMPT_LENGTH = 8;

export interface WritingPrompt {
  /** `places-01` for a built-in prompt; a UUID for one an administrator added. */
  id: string;
  topic: PromptTopic;
  text: string;
  builtIn: boolean;
}

type Seed = readonly [PromptTopic, readonly string[]];

const SEEDS: readonly Seed[] = [
  [
    'places',
    [
      'Describe a crossroads that every traveller in your world has passed through, and why it never became a city.',
      'Which place in your world is the loudest, and what does everyone there have to shout over?',
      'Sketch a village that moves with the seasons. Where does it stand in winter, and who is left behind?',
      'What is the most dangerous bridge in your world, and who keeps it standing?',
      'Invent a market that only opens for one night a year. What can be bought there that cannot be bought anywhere else?',
      'Where do the dead of your world rest, and who looks after the ground?',
      'Describe a border that is clear on the map but meaningless on the ground.',
      'Which building would a stranger notice first on arriving in your capital, and what do the locals say about it?',
      'Write about a place that was beautiful once and is now avoided. What changed?',
      'Imagine a harbour, a mountain pass or a ford that is the reason a whole region is rich. What happens when it is blocked?',
    ],
  ],
  [
    'people',
    [
      'Introduce someone who is respected by everyone and trusted by almost no one.',
      'Who in your world has a job that did not exist a generation ago? How did they come to it?',
      'Write about a healer who is better at listening than at medicine.',
      'Describe a teacher whose most important lesson was never said aloud.',
      'Who is the oldest person alive in your world, and what do they refuse to talk about?',
      'Invent a person who has lived in two countries that are now at war, and who belongs to neither.',
      'What does a retired soldier, sailor or guard do on an ordinary morning?',
      'Describe a ruler who is liked by the people and disliked by every adviser.',
      'Who keeps the records in a small town, and what have they chosen not to write down?',
      'Write about two people who share a surname and a long, quiet feud.',
    ],
  ],
  [
    'history',
    [
      'Pick a famous battle from your world. How would the losing side tell it to their children?',
      'What was the last great invention, and who tried to stop it?',
      'Describe a treaty that everyone signed and no one meant to keep.',
      'Which event do people in your world mark with a holiday, and what do they leave out when they retell it?',
      'Write the first line of a history book that was banned in half the realm.',
      'What was lost in the last great fire, flood or fall, and who is still looking for it?',
      'Invent a hero who is remembered wrongly. What did they really do?',
      'How did the oldest road in your world come to be, and who first walked it?',
      'Describe a city that was founded by mistake.',
      'Which year do the old people still count from, and why not a newer one?',
    ],
  ],
  [
    'magic',
    [
      'What does magic cost in your world, and who pays when it is used carelessly?',
      'Describe a spell, charm or rite that is taught to children as a game.',
      'Who is forbidden to use magic, and what do they do instead?',
      'Invent a creature that most people have never seen but everyone has a story about.',
      'Write about a wonder that is so common that people have stopped noticing it.',
      'What would a shopkeeper charge for a small, reliable charm? Who sells a better one, and why do they hide?',
      'Describe how the weather is understood in your world: a science, a mood or an argument?',
      'Which magical object is the most ordinary-looking one in your world?',
      'What happens to magic in a place where nobody believes in it?',
      'Invent a trade that exists only because of one odd magical fact.',
    ],
  ],
  [
    'culture',
    [
      'What do people say when they greet each other, and what does it mean if someone says it wrongly?',
      'Describe a festival that began as a warning.',
      'Which food is eaten only at funerals, and why that one?',
      'Write the rules of a game played by children in every village, however far apart.',
      'How do people in your world tell the time when there is no clock?',
      'Describe a custom that visitors find rude and locals find kind.',
      'Which story does every culture in your world tell in some form, and how does each one end it?',
      'What do people wear when they want to be taken seriously?',
      'Invent a proverb and the true story behind it.',
      'How does your world say goodbye to someone who is leaving for good?',
    ],
  ],
  [
    'conflict',
    [
      'What two groups in your world are always at odds over something small that stands for something large?',
      'Describe a rebellion that began with a missing shipment.',
      'Who profits when the roads are unsafe?',
      'Write about a spy who has forgotten which side they were first working for.',
      'What is the cruellest law in your world, and who benefits from it staying?',
      'Invent a truce that has lasted a hundred years because both sides forgot what to be angry about.',
      'Describe a negotiation where the most important person never speaks.',
      'What does a family quarrel look like when the family owns half a city?',
      'Who is smuggling what, and which official looks the other way?',
      'Write about a duel that was settled by a third party who was never invited.',
    ],
  ],
  [
    'everyday',
    [
      'What does a normal breakfast look like in your world, and how far did it travel?',
      'Describe the sounds of a city waking up before dawn.',
      'Which chore does everyone hate, and what clever trick makes it bearable?',
      'How does a family in your world keep warm, or cool, through the worst part of the year?',
      'What do people carry in their pockets every day?',
      'Write about the shop or workshop that everyone in the neighbourhood depends on without thinking about it.',
      'Describe how news travels from the capital to a remote farm, and how much of it is true on arrival.',
      'What is the worst job in town, and who does it with pride?',
      'How do people in your world celebrate a small, private win?',
      'Describe a rainy evening in the poorest street and in the richest one.',
    ],
  ],
];

/** The built-in prompts, in a fixed order (topic by topic), each with a stable id. */
export const WRITING_PROMPTS: readonly WritingPrompt[] = SEEDS.flatMap(([topic, texts]) =>
  texts.map((text, index): WritingPrompt => ({
    id: `${topic}-${String(index + 1).padStart(2, '0')}`,
    topic,
    text,
    builtIn: true,
  })),
);

export function builtInPrompt(id: string): WritingPrompt | undefined {
  return WRITING_PROMPTS.find((prompt) => prompt.id === id);
}

/** A UTC date as `YYYY-MM-DD`. Everyone is on the same day at the same moment, wherever they are. */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** A small, stable hash of text (FNV-1a), so a date always maps to the same number. */
function hashText(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * The prompt of the day: chosen from the built-in list by the date alone, the same for everyone
 * and the same every time it is asked. Days are UTC, `YYYY-MM-DD`.
 */
export function promptOfTheDay(day: string): WritingPrompt {
  return WRITING_PROMPTS[hashText(`atlas-prompt:${day}`) % WRITING_PROMPTS.length]!;
}

/** What the prompts page and the "prompt of the day" cards read. */
export interface PromptsPayload {
  /** The UTC date the prompt of the day was chosen for. */
  day: string;
  today: WritingPrompt;
  /** Prompts an administrator added, newest first. */
  custom: WritingPrompt[];
}

export const promptInputSchema = z.object({
  topic: z.enum(PROMPT_TOPICS),
  text: z
    .string()
    .trim()
    .min(MIN_PROMPT_LENGTH, 'Write a few more words')
    .max(MAX_PROMPT_LENGTH, `Keep it under ${MAX_PROMPT_LENGTH} characters`),
});
export type PromptInput = z.infer<typeof promptInputSchema>;

/** The prompts on a topic (all of them for no topic). */
export function promptsOnTopic<T extends { topic: PromptTopic }>(
  prompts: readonly T[],
  topic: PromptTopic | null,
): T[] {
  return topic ? prompts.filter((prompt) => prompt.topic === topic) : [...prompts];
}

/** A shuffled copy (Fisher-Yates) using the given random function (0 up to, not including, 1). */
export function shufflePrompts<T>(prompts: readonly T[], random: () => number = Math.random): T[] {
  const out = [...prompts];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** The line kept in the summary of an entry written in answer to a prompt. */
export function promptReferenceLine(text: string): string {
  return `Written for the prompt: ${text}`;
}
