import { createContext } from 'react';
import type { MentionablePerson } from '@atlas/shared';

/** The people who can be mentioned on the page a comments view is about. */
export const PeopleContext = createContext<MentionablePerson[]>([]);
/** The comment to scroll to and mark when comments open from a link or a highlight. */
export const FocusContext = createContext<string | null>(null);
