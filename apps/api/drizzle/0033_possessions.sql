-- Selling to a character: a "Possessions" list on the built-in Character type, added to worlds that
-- already have it unless a field with the same key is already there.
UPDATE "entity_types"
SET "field_schema" = "field_schema" || '[{"key":"possessions","label":"Possessions","type":"inventory"}]'::jsonb
WHERE "key" = 'character' AND "is_builtin" AND NOT ("field_schema" @> '[{"key":"possessions"}]'::jsonb);
