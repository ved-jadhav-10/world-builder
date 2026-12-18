import { useState } from 'react';

/** A little state for "show more": how many items to ask for, growing a page at a time. */
export function usePageSize(step = 50) {
  const [limit, setLimit] = useState(step);
  return { limit, more: () => setLimit((n) => n + step), reset: () => setLimit(step) };
}
