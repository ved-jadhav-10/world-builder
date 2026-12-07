import { Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useSearch } from '@/api/queries';
import { BulkPanel, SelectButton } from '@/components/bulk-bar';
import { EntityRow } from '@/components/entity-row';
import { Input, NativeSelect } from '@/components/ui/inputs';
import { EmptyState, PageSpinner } from '@/components/ui/misc';
import { useDebounced } from '@/lib/use-debounced';
import { useBulkSelection } from '@/lib/use-bulk-selection';
import { useWorld } from '@/lib/world-context';

/** The most results the page asks for. The search itself caps at this many. */
const RESULT_LIMIT = 50;

/**
 * Every match for a search, as a list. Unlike the quick search window it lets a GM pick results
 * (across types) and change them all at once: who can see them, tags, the Trash, or, when they
 * are all of one type, a move to another type.
 */
export function SearchPage() {
  const { world, types, canEdit } = useWorld();
  const [params, setParams] = useSearchParams();
  const urlQuery = params.get('q') ?? '';
  const [text, setText] = useState(urlQuery);
  const typeId = params.get('type') ?? '';
  const q = useDebounced(text.trim(), 250);
  const {
    data: results = [],
    isPending,
    isFetching,
  } = useSearch(world.id, q, {
    typeId: typeId || undefined,
    limit: RESULT_LIMIT,
  });
  const selection = useBulkSelection(results);

  // The address follows what was typed, and a search started from the quick window while this
  // page is open (a new address nobody here wrote) fills the box.
  const written = useRef(urlQuery);
  useEffect(() => {
    if (q === written.current) return;
    written.current = q;
    const copy = new URLSearchParams(params);
    if (q) copy.set('q', q);
    else copy.delete('q');
    setParams(copy, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  useEffect(() => {
    if (urlQuery === written.current) return;
    written.current = urlQuery;
    setText(urlQuery);
  }, [urlQuery]);

  const setType = (type: string) => {
    const copy = new URLSearchParams(params);
    if (type) copy.set('type', type);
    else copy.delete('type');
    setParams(copy, { replace: true });
  };

  return (
    <div>
      <h1 className="font-serif text-2xl font-semibold">Search</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Find entries by name, alias or any of their text.
      </p>
      <form
        role="search"
        className="mt-4 flex flex-wrap gap-2"
        onSubmit={(event) => event.preventDefault()}
      >
        <div className="relative min-w-60 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search"
            autoFocus
            className="pl-9"
            placeholder={`Search ${world.name}…`}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <NativeSelect
          aria-label="Type"
          className="w-auto"
          value={typeId}
          onChange={(event) => setType(event.target.value)}
        >
          <option value="">Every type</option>
          {types.map((type) => (
            <option key={type.id} value={type.id}>
              {type.name}
            </option>
          ))}
        </NativeSelect>
        {canEdit && results.length > 0 ? <SelectButton selection={selection} /> : null}
      </form>

      {selection.selecting ? (
        <BulkPanel
          selection={selection}
          shown={results.length}
          hasMore={results.length >= RESULT_LIMIT}
        />
      ) : null}

      <div className="mt-4">
        {!q ? (
          <EmptyState icon={<Search />} title="Type something to search">
            Names, aliases, summaries, notes and field values are all searched.
          </EmptyState>
        ) : isPending && isFetching ? (
          <PageSpinner />
        ) : results.length === 0 ? (
          <EmptyState icon={<Search />} title="No matches">
            Nothing matches “{q}”.
          </EmptyState>
        ) : (
          <>
            <ul className="-mx-3 divide-y divide-border/60">
              {results.map((entity) => (
                <EntityRow
                  key={entity.id}
                  entity={entity}
                  showType
                  selection={
                    selection.selecting
                      ? {
                          selected: selection.isPicked(entity.id),
                          onToggle: () => selection.toggle(entity.id),
                        }
                      : undefined
                  }
                />
              ))}
            </ul>
            {results.length >= RESULT_LIMIT ? (
              <p className="mt-3 text-sm text-muted-foreground">
                Showing the first {RESULT_LIMIT} matches. Narrow the search to see others.
              </p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

export { SearchPage as Component };
