interface RowGroup {
  key: string;
  items: readonly { id: string }[];
}

/** One line of the content tree: a group's heading, or an article under it. */
export type TreeRow<G extends RowGroup> =
  | { kind: 'group'; key: string; group: G; open: boolean; count: number }
  | { kind: 'item'; key: string; group: G; item: G['items'][number]; last: boolean };

/**
 * The content tree as one flat list of lines, so a long outline can be drawn a window at a time.
 * A closed group has just its heading; an open one has its articles after it.
 */
export function flattenGroups<G extends RowGroup>(
  groups: readonly G[],
  isOpen: (key: string) => boolean,
): TreeRow<G>[] {
  const rows: TreeRow<G>[] = [];
  for (const group of groups) {
    const open = isOpen(group.key);
    rows.push({ kind: 'group', key: `g:${group.key}`, group, open, count: group.items.length });
    if (!open) continue;
    group.items.forEach((item, index) =>
      rows.push({
        kind: 'item',
        // An article under two tags appears twice, so its key names the group as well.
        key: `i:${group.key}:${item.id}`,
        group,
        item,
        last: index === group.items.length - 1,
      }),
    );
  }
  return rows;
}
