import {
  bookLastChoicesSchema,
  bookLicencesSchema,
  type BOOK_AUDIENCES,
  type BOOK_PAPERS,
  type BOOK_STYLES,
  type BookLicences,
  type BookSettingsInput,
} from '@atlas/shared';

/*
 * The last choices made on "Publish as a book", remembered per world in this browser (never sent
 * anywhere but with the request that makes the book). Anything unreadable falls back to the defaults.
 */

export interface BookChoices {
  title: string;
  subtitle: string;
  author: string;
  coverImageId: string | null;
  style: (typeof BOOK_STYLES)[number];
  audience: (typeof BOOK_AUDIENCES)[number];
  paper: (typeof BOOK_PAPERS)[number];
  groupByType: boolean;
  entryIds: string[];
  licences: BookLicences;
}

export const defaultBookChoices = (worldName: string): BookChoices => ({
  title: worldName,
  subtitle: '',
  author: '',
  coverImageId: null,
  style: 'rulebook',
  audience: 'gm',
  paper: 'a4',
  groupByType: true,
  entryIds: [],
  licences: bookLicencesSchema.parse({}),
});

const key = (worldId: string) => `atlas.book.${worldId}`;

/** Reads saved choices on top of the defaults, ignoring anything that is not valid. */
export function parseBookChoices(raw: string | null, worldName: string): BookChoices {
  const defaults = defaultBookChoices(worldName);
  if (!raw) return defaults;
  try {
    const parsed = bookLastChoicesSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return defaults;
    const saved = parsed.data;
    return {
      title: saved.title ?? defaults.title,
      subtitle: saved.subtitle ?? defaults.subtitle,
      author: saved.author ?? defaults.author,
      coverImageId: saved.coverImageId ?? null,
      style: saved.style ?? defaults.style,
      audience: saved.audience ?? defaults.audience,
      paper: saved.paper ?? defaults.paper,
      groupByType: saved.groupByType ?? defaults.groupByType,
      entryIds: saved.entryIds ?? defaults.entryIds,
      licences: saved.licences ?? defaults.licences,
    };
  } catch {
    return defaults;
  }
}

export function loadBookChoices(worldId: string, worldName: string): BookChoices {
  try {
    return parseBookChoices(localStorage.getItem(key(worldId)), worldName);
  } catch {
    return defaultBookChoices(worldName);
  }
}

export function saveBookChoices(worldId: string, choices: BookChoices) {
  try {
    localStorage.setItem(key(worldId), JSON.stringify(choices));
  } catch {
    // Storage that will not save only means the choices last for this visit.
  }
}

/** The request body for the book: the choices, with only entries that exist. */
export const bookRequest = (choices: BookChoices): BookSettingsInput => ({ ...choices });
