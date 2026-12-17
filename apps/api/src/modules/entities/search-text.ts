import {
  deriveGmSearchText,
  deriveSearchText,
  searchHiddenFieldKeys,
  type FieldDefinition,
  type SearchableEntity,
} from '@atlas/shared';

/**
 * Both stored search texts of an entry, to be set together on every write that changes its name,
 * aliases, summary, body, fields or type: the shared one every audience is searched by, and the
 * GM's own extra words (GM-only and date-held field values, date blocks) that only a GM search
 * reads. See `searchEntities`.
 */
export function searchColumns(
  entity: SearchableEntity,
  fieldSchema: readonly FieldDefinition[],
): { searchText: string; gmSearchText: string } {
  const hidden = searchHiddenFieldKeys(fieldSchema);
  return {
    searchText: deriveSearchText(entity, hidden),
    gmSearchText: deriveGmSearchText(entity, hidden),
  };
}
