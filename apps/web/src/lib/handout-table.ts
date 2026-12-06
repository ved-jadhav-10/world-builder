/** The address of the full-screen view of a handout, for a screen shared with the table. */
export const handoutTablePath = (base: string, handoutId: string) =>
  `${base}/handouts/${handoutId}/table`;

/** Is this page the table view? It shows only the handout, with no sidebar or other chrome. */
export const isHandoutTablePath = (pathname: string, base: string) =>
  pathname.startsWith(`${base}/handouts/`) && pathname.endsWith('/table');
