import { Link } from 'react-router';
import type { EntitySummary, SearchResult } from '@atlas/shared';
import { EntityIcon } from '@/components/entity-icon';
import { joinMeta, timeAgo } from '@/lib/utils';
import { VisibilityBadge } from '@/lib/visibility';
import { useWorld } from '@/lib/world-context';

/** A list entry, or a search result, which has no visibility or update time. */
export type EntityRowData = SearchResult & Partial<Pick<EntitySummary, 'visibility' | 'updatedAt'>>;

export function EntityRow({
  entity,
  showType = false,
  selection,
  as: Wrapper = 'li',
}: {
  entity: EntityRowData;
  /** 'div' when a list that is not a <ul> (a virtualised one) holds the row. */
  as?: 'li' | 'div';
  showType?: boolean;
  /** When given, the row has a checkbox for picking it in bulk edit. */
  selection?: { selected: boolean; onToggle: () => void };
}) {
  const { typeById, base, audience } = useWorld();
  const type = typeById.get(entity.typeId);
  return (
    <Wrapper className={selection ? 'flex items-start' : undefined}>
      {selection ? (
        <input
          type="checkbox"
          checked={selection.selected}
          onChange={selection.onToggle}
          aria-label={`Select ${entity.name}`}
          className="mt-4 size-4 shrink-0 accent-primary"
        />
      ) : null}
      <Link
        to={`${base}/e/${entity.id}`}
        className={
          selection
            ? 'flex min-w-0 flex-1 items-start gap-3 rounded-lg px-3 py-3 transition-colors hover:bg-muted'
            : 'flex items-start gap-3 rounded-lg px-3 py-3 transition-colors hover:bg-muted'
        }
      >
        <EntityIcon icon={type?.icon ?? 'file-text'} color={type?.color} className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="truncate font-medium">{entity.name}</span>
            {audience === 'gm' && entity.visibility ? (
              <VisibilityBadge visibility={entity.visibility} />
            ) : null}
            {entity.aliases.length ? (
              <span className="truncate text-xs text-muted-foreground">
                {entity.aliases.join(' · ')}
              </span>
            ) : null}
          </div>
          {entity.summary ? (
            <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{entity.summary}</p>
          ) : null}
        </div>
        <span className="shrink-0 text-xs text-muted-foreground">
          {joinMeta(showType && type?.name, entity.updatedAt && timeAgo(entity.updatedAt))}
        </span>
      </Link>
    </Wrapper>
  );
}
