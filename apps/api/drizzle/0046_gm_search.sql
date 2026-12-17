ALTER TABLE "entities" ADD COLUMN "gm_search_text" text;--> statement-breakpoint
ALTER TABLE "entities" ADD COLUMN "gm_search_vector" "tsvector" GENERATED ALWAYS AS (CASE WHEN coalesce(gm_search_text, '') = '' THEN ''::tsvector ELSE to_tsvector('simple'::regconfig, search_text || ' ' || gm_search_text) END) STORED;--> statement-breakpoint
CREATE INDEX "entities_gm_search_idx" ON "entities" USING gin ("gm_search_vector");--> statement-breakpoint
-- Fill the GM-only search words for entries that already exist: GM-only and date-held field
-- values, and the text of spoiler blocks that wait for an in-world date. New writes keep it
-- up to date in the app. An entry with none gets an empty string, which costs nothing.
UPDATE "entities" e SET "gm_search_text" = coalesce((
  SELECT string_agg(x.txt, ' ') FROM (
    SELECT v #>> '{}' AS txt
    FROM "entity_types" t
      CROSS JOIN LATERAL jsonb_array_elements(t."field_schema") f
      CROSS JOIN LATERAL jsonb_path_query(coalesce(e."fields" -> (f ->> 'key'), 'null'::jsonb), 'lax $.**') v
    WHERE t."id" = e."type_id"
      AND (f ->> 'gmOnly' = 'true' OR f ->> 'type' = 'encounter' OR f ? 'revealDay')
      AND jsonb_typeof(v) = 'string'
    UNION ALL
    SELECT w #>> '{}'
    FROM jsonb_path_query(e."body", 'strict $.** ? (@.type == "spoilerBlock" && (@.attrs.revealDay.type() == "number" || @.attrs.byDate == true))') b
      CROSS JOIN LATERAL jsonb_path_query(b, 'strict $.**.text') w
    WHERE jsonb_typeof(w) = 'string'
  ) x WHERE x.txt <> ''
), '') WHERE e."gm_search_text" IS NULL;
