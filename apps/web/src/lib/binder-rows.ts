/** One line of the manuscript contents: a book, part, chapter or scene, and how deep it sits. */
export interface BinderRow<N> {
  node: N;
  depth: number;
}

/**
 * The contents as one flat list of the lines that are showing, so a long manuscript can be drawn a
 * window at a time. The children of a collapsed node are left out.
 */
export function visibleBinderRows<N extends { id: string }>(
  childrenOf: (parentId: string | null) => readonly N[],
  collapsed: ReadonlySet<string>,
): BinderRow<N>[] {
  const rows: BinderRow<N>[] = [];
  // Walked with a stack, not recursion, so a deep outline cannot overflow it.
  const stack: BinderRow<N>[] = childrenOf(null)
    .map((node) => ({ node, depth: 0 }))
    .reverse();
  while (stack.length > 0) {
    const row = stack.pop()!;
    rows.push(row);
    if (collapsed.has(row.node.id)) continue;
    const kids = childrenOf(row.node.id);
    for (let i = kids.length - 1; i >= 0; i--) {
      stack.push({ node: kids[i]!, depth: row.depth + 1 });
    }
  }
  return rows;
}
