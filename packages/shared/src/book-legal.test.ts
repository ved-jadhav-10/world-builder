import { describe, expect, it } from 'vitest';
import {
  legalNotices,
  needsLegalPage,
  ORC_NOTICE,
  SRD_51_STATEMENT,
  SRD_52_STATEMENT,
} from './book-legal';
import { bookLicencesSchema, bookSettingsSchema } from './schemas/book';

const licences = (input: Record<string, unknown> = {}) => bookLicencesSchema.parse(input);

describe('the legal page', () => {
  it('is empty when nothing is ticked and there is no copyright line', () => {
    expect(legalNotices(licences())).toEqual([]);
    expect(needsLegalPage(licences())).toBe(false);
  });

  it('puts the official SRD statements in word for word', () => {
    const notices = legalNotices(licences({ srd52: true, srd51: true }));
    expect(notices.map((n) => n.text)).toEqual([SRD_52_STATEMENT, SRD_51_STATEMENT]);
    expect(SRD_52_STATEMENT).toMatch(
      /^This work includes material from the System Reference Document 5\.2\.1/,
    );
    expect(SRD_52_STATEMENT).toContain('https://creativecommons.org/licenses/by/4.0/legalcode');
    expect(SRD_51_STATEMENT).toContain(
      'https://dnd.wizards.com/resources/systems-reference-document',
    );
  });

  it("starts with the GM's own copyright line", () => {
    const notices = legalNotices(licences({ srd52: true, copyrightLine: ' © 2026 Pippa Quill. ' }));
    expect(notices[0]).toEqual({ heading: 'Copyright', text: '© 2026 Pippa Quill.' });
    expect(notices).toHaveLength(2);
  });

  it('credits a Creative Commons work with title, author, link, licence and changes', () => {
    const [notice] = legalNotices(
      licences({
        ccWorks: [
          {
            licence: 'cc_by_sa',
            title: 'The Lost Mine',
            author: 'A. Writer',
            link: 'https://example.org/mine',
            modified: true,
          },
        ],
      }),
    );
    expect(notice!.text).toContain('"The Lost Mine" by A. Writer (https://example.org/mine)');
    expect(notice!.text).toContain('Attribution-ShareAlike 4.0 International License');
    expect(notice!.text).toContain('https://creativecommons.org/licenses/by-sa/4.0/');
    expect(notice!.text).toContain('changes the work');
    expect(notice!.text).toContain('same licence');
    const [plain] = legalNotices(licences({ ccWorks: [{ licence: 'cc_by', title: 'Map' }] }));
    expect(plain!.text).toBe(
      '"Map" is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/.',
    );
  });

  it('writes the ORC notice with the works used and what the book reserves', () => {
    const [notice] = legalNotices(
      licences({
        orc: true,
        orcWorks: [{ title: 'Core Rules', copyright: '© 2024 Studio', author: 'Jo Smith' }],
        orcReserved: 'The Red Court',
      }),
    );
    expect(notice!.text).toContain(ORC_NOTICE);
    expect(ORC_NOTICE).toContain('TX 9-307-067');
    expect(notice!.text).toContain('Licensed Material: Core Rules, © 2024 Studio, Jo Smith.');
    expect(notice!.text).toContain(
      'Reserved Material elements in this product include: The Red Court',
    );
  });
});

describe('book settings', () => {
  it('fills in defaults and needs a title and an entry', () => {
    const ok = bookSettingsSchema.parse({
      title: 'My book',
      entryIds: ['6f1f8f0e-9d3a-4a40-8a3e-0c9a5b8f2b11'],
    });
    expect(ok.style).toBe('rulebook');
    expect(ok.audience).toBe('gm');
    expect(ok.licences.srd52).toBe(false);
    expect(bookSettingsSchema.safeParse({ title: '', entryIds: [] }).success).toBe(false);
    expect(bookSettingsSchema.safeParse({ title: 'x', entryIds: [] }).success).toBe(false);
  });
});
