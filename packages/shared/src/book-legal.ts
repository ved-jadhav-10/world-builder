import type { BookLicences, BookOrcWork } from './schemas/book';
import type { GameSystem } from './system-pack';

/*
 * The "Legal" page of a published book: the statements each licence the GM ticks requires.
 *
 * Checked against the official sources when this was written (December 2026):
 * - SRD 5.2.1 and SRD 5.1: the "Legal Information" pages of Wizards of the Coast's own SRD PDFs
 *   (media.dndbeyond.com/compendium-images/srd/5.2/SRD_CC_v5.2.1.pdf and .../5.1/SRD_CC_v5.1.pdf).
 *   Both say to include the attribution statement, and nothing else about Wizards.
 * - ORC License: section III "Required Notice" of the licence text (azoralaw.com, the registered
 *   text TX 9-307-067): the ORC Notice, an Attribution Notice naming each licensor and creator,
 *   a Reserved Material notice, and a Sample Notice.
 * NOT checked against a primary source in that session: the Creative Commons wording below. It
 * follows the attribution rules of CC BY 4.0 / CC BY-SA 4.0 section 3(a) (creator, copyright
 * notice, licence, disclaimer, link, say if modified) and Creative Commons' title-author-source-
 * licence habit, but is not a quotation. The SRD 5.2 statement is for version 5.2.1, the version
 * Wizards publishes today; a book built on the earlier 5.2 text should check that wording.
 */

export const SRD_52_STATEMENT =
  'This work includes material from the System Reference Document 5.2.1 ("SRD 5.2.1") by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2.1 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.';

export const SRD_51_STATEMENT =
  'This work includes material taken from the System Reference Document 5.1 ("SRD 5.1") by Wizards of the Coast LLC and available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the Creative Commons Attribution 4.0 International License available at https://creativecommons.org/licenses/by/4.0/legalcode.';

export const ORC_NOTICE =
  'This product is licensed under the ORC License located at the Library of Congress at TX 9-307-067 and available online at various locations including https://azoralaw.com/orclicense and others. All warranties are disclaimed as set forth therein.';

export const CC_LICENCE_LINKS = {
  cc_by: {
    name: 'Creative Commons Attribution 4.0 International License',
    url: 'https://creativecommons.org/licenses/by/4.0/',
  },
  cc_by_sa: {
    name: 'Creative Commons Attribution-ShareAlike 4.0 International License',
    url: 'https://creativecommons.org/licenses/by-sa/4.0/',
  },
} as const;

/** One part of the Legal page. */
export interface LegalNotice {
  heading: string;
  text: string;
}

/** The plain warning shown next to the licence choices (and nowhere in the book). */
export const NON_SRD_WARNING =
  'Only the material the SRD actually contains can be published this way. Anything from Wizards of the Coast that is not in the SRD (named settings, most monsters, the Player\'s Handbook text, product art) must not be put in a book. Wizards also asks for no other credit than the statement above; you may say your book is "compatible with fifth edition" or "5E compatible".';

/**
 * The notices the ticked licences require, in order: the GM's own copyright line, then each
 * licence. Nothing ticked and no copyright line gives an empty list (and the book has no Legal page).
 */
export function legalNotices(licences: BookLicences): LegalNotice[] {
  const notices: LegalNotice[] = [];
  const own = licences.copyrightLine.trim();
  if (own) notices.push({ heading: 'Copyright', text: own });
  if (licences.srd52)
    notices.push({ heading: 'System Reference Document 5.2.1', text: SRD_52_STATEMENT });
  if (licences.srd51)
    notices.push({ heading: 'System Reference Document 5.1', text: SRD_51_STATEMENT });

  for (const work of licences.ccWorks) {
    const licence = CC_LICENCE_LINKS[work.licence];
    const author = work.author.trim();
    const link = work.link.trim();
    const parts = [
      `"${work.title.trim()}"${author ? ` by ${author}` : ''}${link ? ` (${link})` : ''} is licensed under the ${licence.name}, available at ${licence.url}.`,
    ];
    if (work.modified) parts.push('This book changes the work.');
    if (work.licence === 'cc_by_sa') {
      parts.push(
        'Anything made from it must be shared under the same licence or a compatible one.',
      );
    }
    notices.push({ heading: 'Creative Commons', text: parts.join(' ') });
  }

  if (licences.orc) {
    const works = licences.orcWorks.map((work) =>
      [work.title.trim(), work.copyright.trim(), work.author.trim()].filter(Boolean).join(', '),
    );
    const lines = [ORC_NOTICE];
    if (works.length > 0) {
      lines.push(`This product is based on the following Licensed Material: ${works.join('; ')}.`);
    }
    const reserved = licences.orcReserved.trim();
    if (reserved) lines.push(`Reserved Material elements in this product include: ${reserved}`);
    notices.push({ heading: 'ORC License', text: lines.join('\n\n') });
  }
  return notices;
}

/** Whether anything in the choices needs a Legal page. */
export const needsLegalPage = (licences: BookLicences): boolean =>
  legalNotices(licences).length > 0;

// ---- The Pathfinder 2e pack ---------------------------------------------------------------------

/**
 * The work the Pathfinder 2e pack's numbers come from (the encounter budget and XP tables, the
 * multiple attack penalty and the degrees of success), credited as the ORC License's Attribution
 * Notice asks. The pack carries no text of the rulebooks, no creatures and no art.
 *
 * NOT reviewed by a lawyer: the title and the copyright line are written from the published
 * books' own credit lines and the licence's wording, and the owner should check them (and whether
 * the plain compatibility line below is wanted) before a book that uses the pack is published.
 */
export const PF2E_ORC_WORK: BookOrcWork = {
  title: 'Pathfinder Player Core and Pathfinder GM Core (Second Edition, remaster)',
  copyright: '© Paizo Inc.',
  author: '',
};

/** The plain compatibility wording shown with the pack. No logo, and nothing that says "official". */
export const PF2E_COMPATIBILITY_NOTE =
  'Compatible with Pathfinder Second Edition (remaster). This is an independent work: it is not published, endorsed or approved by Paizo Inc.';

/**
 * The licences a book needs once the world's game system is taken into account: a world that
 * uses the SRD always carries the SRD 5.2.1 statement, and a Pathfinder 2e world always carries
 * the ORC Notice and the attribution to Paizo's ORC-licensed rules (added once, even if the GM
 * ticked ORC and credited the same work themselves).
 */
export function licencesWithPacks(
  licences: BookLicences,
  pack: { usesSrd: boolean; system: GameSystem },
): BookLicences {
  let next = licences;
  if (pack.usesSrd) next = { ...next, srd52: true };
  if (pack.system === 'pf2e_remaster') {
    const credited = next.orcWorks.some(
      (work) => work.title.trim().toLowerCase() === PF2E_ORC_WORK.title.toLowerCase(),
    );
    next = {
      ...next,
      orc: true,
      orcWorks: credited ? next.orcWorks : [...next.orcWorks, PF2E_ORC_WORK],
    };
  }
  return next;
}

/** The ORC Notice and attribution the pack puts on a book's Legal page, for the pack card. */
export function pf2ePackNotice(): LegalNotice {
  const licences = licencesWithPacks(
    {
      srd52: false,
      srd51: false,
      orc: false,
      orcWorks: [],
      orcReserved: '',
      ccWorks: [],
      copyrightLine: '',
    },
    { usesSrd: false, system: 'pf2e_remaster' },
  );
  return legalNotices(licences)[0]!;
}
