# Scrivener fixtures

Real Scrivener projects, copied from public repositories under the MIT licence, used by
`rtf-import.test.ts`, `scrivener-import.test.ts` and the API and web import tests. Only the files
the importer reads were kept (the .scrivx binder, the document, synopsis, notes and style files,
and one PDF to show a research PDF is skipped). Settings, search indexes, thumbnails, snapshots
and compile formats were left out.

| Folder | Made by | Source | Licence |
| --- | --- | --- | --- |
| `Corn.scriv` | Scrivener 3 for Mac (`SCRMAC-3.5`), the Short Story template with a short story in it | https://github.com/roethlar/ChickenScratch, `samples/Corn.scriv`, commit 092f7607ff26dd4efba85471003b1394b042dd30 | MIT, "ChickenScratch contributors" |
| `Zoe 2.scriv` | Scrivener 3 for Mac, a short story | same repository, `samples/Zoe 2.scriv` | MIT |
| `Crit 2.scriv` | Scrivener 3 for Mac, a draft document with no title | same repository, `samples/Crit 2.scriv` | MIT |
| `paperStarter.scriv` | Scrivener for Windows 1.9 (`SCRWIN-1.9.16.0`, project format 1.5, the Scrivener 2 layout: `Files/Docs/<id>.rtf` and `<id>_synopsis.txt`), a paper template with nested folders, labels and statuses | https://github.com/plbt5/ScrivenerTemplate4ScientificPaper, `paperStarter.scriv`, commit ba6a0032d5fc4846cbbb7e68fea47d1e9e7de7ce | MIT, Copyright (c) 2018 Paul Brandt |

Two documents that held an e-mail address (the "First Page Header" template pages of `Corn` and
`Zoe 2`) were left out; the binder still lists them, which is a useful case (a document whose
file is missing). The story text in `Corn`, `Zoe 2` and `Crit 2` came with the ChickenScratch
repository, which does not name its author; it is kept only as test input.

## What these show

- Scrivener 3 layout: `Files/Data/<UUID>/content.rtf`, `content.styles` (paragraph styles, looked
  up in `Files/styles.xml`), binder item types `DraftFolder`, `ResearchFolder`, `TrashFolder`,
  `Folder`, `Text`, `PDF`, items with no `Title`, a Trash holding documents and folders, and the
  fiction template's empty `Characters` and `Places` folders (`Corn`).
- Scrivener 2 layout: `Files/Docs/<ID>.rtf`, synopsis files, a document with a synopsis and no
  text file (`32_synopsis.txt` and so on), three levels of nesting, label and status settings.
- Mac (Cocoa) and Windows RTF: italics set with fonts, `舗` with its `\'92` fallback, `\'e9`,
  `\super`, tables, lists.

## Not in these fixtures, so not checked against a real file

No committed real project has a notes page (`notes.rtf` in Scrivener 3, `<ID>_notes.rtf` in 2),
an inline annotation, an inline footnote, or a "Heading n" paragraph style in a document body.
Those paths were written from open-source readers of the format and from samples that could be
read but are not licensed for reuse, and are tested with small hand-made inputs, so treat them as
**read from documentation, not verified against a file Scrivener wrote** for this importer:

- Inline annotations are literal text inside the RTF: `{\Scrv_annot \color={\R=..\G=..\B=..}
  \text=` ... `\end_Scrv_annot}`; inline footnotes `{\Scrv_fn=` ... `\end_Scrv_fn}`; preserve
  formatting `{\Scrv_ps=` ... `\end_Scrv_ps}`; style markers `<$Scr_Ps::N>` ... `<!$Scr_Ps::N>`,
  `<$Scr_H::N>` and `<$ScrKeepWithNext>`. Read from the notes in
  https://github.com/jacquetc/skribisto (`crates/scrivener_import/src/prose/dialect.rs`), and seen
  in a Scrivener 2 sample in https://github.com/digital-preservation/PRONOM_Research
  (`Submissions/Scrivener/Samples`), which has no licence file, so nothing was copied from it.
- `notes.rtf` and `<ID>_notes.rtf` sit beside the document, the same layout as `synopsis.txt`
  (the same PRONOM samples).
- Scrivener 1 projects (`binder.scrivproj`, `.rtfd` folders) are a different layout and are
  refused with a message.

## Homebrewery

`homebrewery-import.test.ts` does not use a real brew. Brews are user content with no common
licence, and the importer never fetches a link, so no brew was downloaded. Its samples are written
by hand in the V3 dialect as the Homebrewery project documents it (MIT, https://github.com/naturalcrit/homebrewery:
`themes/V3/5ePHB/snippets`, `client/homebrew/brewRenderer`, and the `tests/markdown` files): a
`monster` block with `Term :: value` lines, `note` and `descriptive` boxes, `\page`, `\column`,
`:` spacers, pipe tables, injectors such as `{color:red}`, and raw HTML. Treat the importer as
**checked against the documented syntax, not against a brew exported from Homebrewery**.
