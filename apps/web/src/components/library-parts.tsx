import type { ReactNode } from 'react';
import { LIBRARY_ITEM_KIND_LABELS, type LibraryItemSummary } from '@atlas/shared';
import { Badge } from '@/components/ui/misc';
import { cn, joinMeta } from '@/lib/utils';
import { bytesLabel, ITEM_KIND_ICONS } from '@/lib/library-ui';

/** One library item as a row: its kind, name, what is in it, and where it came from. */
export function LibraryItemRow({
  item,
  actions,
  className,
}: {
  item: LibraryItemSummary;
  actions?: ReactNode;
  className?: string;
}) {
  const Icon = ITEM_KIND_ICONS[item.kind];
  return (
    <li className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3', className)}>
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-48 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
          <span className="break-words">{item.name}</span>
          <Badge>{LIBRARY_ITEM_KIND_LABELS[item.kind]}</Badge>
          {item.gmContent ? <Badge>Holds GM secrets</Badge> : null}
          {item.leftOut ? <Badge>Secrets left out</Badge> : null}
        </p>
        <p className="mt-0.5 break-words text-xs text-muted-foreground">
          {joinMeta(
            item.detail,
            item.sourceWorldName ? `from ${item.sourceWorldName}` : null,
            item.addedBy ? `added by ${item.addedBy.name}` : null,
            bytesLabel(item.bytes),
          )}
        </p>
        {item.note ? <p className="mt-1 text-[13px]">{item.note}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </li>
  );
}
