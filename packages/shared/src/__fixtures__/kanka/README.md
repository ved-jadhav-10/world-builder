# Kanka fixture

A small campaign export laid out as Kanka's JSON export builds it (zip layout, file names and
JSON keys as `ExportService.php`, `ExportableTrait.php` and `Entity::export()` write them in
https://github.com/owlchester/kanka). It was **written by hand from that source, not taken from a
real export**: Kanka's campaign export is made from a Kanka account, which was not available. The
files hold what the importer reads: characters (one private), a location inside another, an
organisation with members, a family, a race, an item, a note with a table, a quest, a map,
a tag, a conversation (left out), a custom module's entity, mentions of every kind, attributes of
each type, aliases, links, posts, traits, relations, an inventory, a reminder and pictures.

`settings/` and `gallery/` are here only to show they are ignored. Used by
`kanka-import.test.ts`.
