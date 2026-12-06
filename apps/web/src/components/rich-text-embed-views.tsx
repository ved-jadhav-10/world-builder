import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { CalendarRange, Dices, EyeOff, Map as MapIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { chapterLabel, spoilerChapterId, wikiChapters, type RollLogEntry } from '@atlas/shared';
import { useMap } from '@/api/atlas-queries';
import { errorMessage } from '@/api/client';
import { useRollTable, useTables } from '@/api/table-queries';
import { useTimeline } from '@/api/timeline-queries';
import { RollResult } from '@/components/roll-panel';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/inputs';
import { useManuscriptTree } from '@/lib/manuscript-tree';
import { useDates } from '@/lib/use-dates';
import { useWorld } from '@/lib/world-context';

/**
 * A "reveal after chapter" block. While writing it is labelled and has a chapter picker; to
 * anyone just reading (players, readers) it is plain content, since only the reader wiki holds
 * it back.
 */
export function SpoilerBlockView(props: NodeViewProps) {
  if (!props.editor.isEditable) {
    return (
      <NodeViewWrapper>
        <NodeViewContent />
      </NodeViewWrapper>
    );
  }
  return <SpoilerBlockEditView {...props} />;
}

function SpoilerBlockEditView({ node, updateAttributes }: NodeViewProps) {
  const { tree } = useManuscriptTree();
  const chapters = useMemo(() => wikiChapters(tree.nodes), [tree.nodes]);
  const chapterId = spoilerChapterId(node);
  const chosen = chapters.find((chapter) => chapter.id === chapterId);
  const label = chosen
    ? `Revealed on the wiki after ${chapterLabel(chosen, true)}`
    : chapterId
      ? 'Its chapter is gone: hidden on the wiki until the whole story'
      : 'Choose a chapter: until then it is hidden on the wiki';
  return (
    <NodeViewWrapper className="spoiler-block">
      <div
        className="spoiler-block-bar mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1"
        contentEditable={false}
      >
        <span className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-primary">
          <EyeOff className="size-3.5" /> {label}
        </span>
        <NativeSelect
          aria-label="Reveal on the wiki after chapter"
          className="h-7 w-auto min-w-40 text-xs"
          value={chapterId}
          disabled={chapters.length === 0}
          onChange={(event) => updateAttributes({ chapterId: event.target.value })}
        >
          <option value="">
            {chapters.length ? 'Choose a chapter…' : 'No chapters in the manuscript yet'}
          </option>
          {chapters.map((chapter) => (
            <option key={chapter.id} value={chapter.id}>
              After {chapterLabel(chapter, true)}
            </option>
          ))}
          {chapterId && !chosen ? <option value={chapterId}>A chapter that is gone</option> : null}
        </NativeSelect>
      </div>
      <NodeViewContent />
    </NodeViewWrapper>
  );
}

/** How a map embedded in an article looks inside the editor and when read. */
export function MapEmbedView({ node }: NodeViewProps) {
  const { world, base } = useWorld();
  const mapId = String(node.attrs.mapId ?? '');
  const { data: map, isError, isPending } = useMap(world.id, mapId);
  return (
    <NodeViewWrapper className="embed-block" contentEditable={false}>
      {isError ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <MapIcon className="size-4" /> This map isn’t available.
        </p>
      ) : isPending || !map ? (
        <p className="text-sm text-muted-foreground">Loading the map…</p>
      ) : (
        <Link
          to={`${base}/atlas/${map.id}`}
          className="flex items-center gap-3 no-underline"
          draggable={false}
        >
          {map.status === 'ready' ? (
            <img
              src={`/api/worlds/${world.id}/maps/${map.id}/thumbnail`}
              alt=""
              className="h-20 w-32 rounded-md border object-cover"
              draggable={false}
            />
          ) : (
            <span className="flex h-20 w-32 items-center justify-center rounded-md border bg-muted text-muted-foreground">
              <MapIcon className="size-6" />
            </span>
          )}
          <span>
            <span className="block text-xs text-muted-foreground">Map</span>
            <span className="block font-medium">{map.name}</span>
            <span className="block text-xs text-muted-foreground">Open the map</span>
          </span>
        </Link>
      )}
    </NodeViewWrapper>
  );
}

/**
 * A rollable table inside an article. Only the GM can roll, so anyone else sees nothing. Rolling
 * goes through the same endpoint as the tables page (so it lands in the roll log) and the result
 * is kept in this view only: the article itself is never changed.
 */
export function TableRollEmbedView({ node }: NodeViewProps) {
  const { canEdit, audience } = useWorld();
  const isGm = canEdit && audience === 'gm';
  return (
    // No box at all for anyone else, so the article reads as if the roller were not there.
    <NodeViewWrapper className={isGm ? 'embed-block' : undefined} contentEditable={false}>
      {isGm ? <TableRoller tableId={String(node.attrs.tableId ?? '')} /> : null}
    </NodeViewWrapper>
  );
}

function TableRoller({ tableId }: { tableId: string }) {
  const { world, base } = useWorld();
  const { data: tables, isPending } = useTables(world.id);
  const rollTable = useRollTable(world.id);
  const [last, setLast] = useState<RollLogEntry | null>(null);
  const [share, setShare] = useState(false);
  const table = tables?.find((t) => t.id === tableId);

  if (isPending) return <p className="text-sm text-muted-foreground">Loading the table…</p>;
  if (!table) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Dices className="size-4" /> This table was deleted.
      </p>
    );
  }

  const roll = () =>
    rollTable.mutate(
      { tableId: table.id, visibility: share ? 'player' : 'gm' },
      { onSuccess: setLast, onError: (e) => toast.error(errorMessage(e)) },
    );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button size="sm" onClick={roll} disabled={rollTable.isPending || table.rowCount < 1}>
          <Dices /> Roll
        </Button>
        <Link
          to={`${base}/tables/${table.id}`}
          className="font-medium no-underline"
          draggable={false}
        >
          {table.name}
        </Link>
        <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={share}
            onChange={(event) => setShare(event.target.checked)}
            className="size-4 accent-primary"
          />
          Show to the players
        </label>
      </div>
      {table.rowCount < 1 ? (
        <p className="text-xs text-muted-foreground">This table has no rows yet.</p>
      ) : null}
      {last ? (
        <div className="rounded-lg border bg-muted/40 p-3 text-sm" aria-live="polite">
          <RollResult entry={last} />
        </div>
      ) : null}
    </div>
  );
}

/** How an embedded timeline looks. */
const TIMELINE_ROWS = 10;

export function TimelineEmbedView({ node }: NodeViewProps) {
  const { world, base, typeById } = useWorld();
  const dates = useDates();
  const { data } = useTimeline(world.id);
  const typeId = typeof node.attrs.typeId === 'string' ? node.attrs.typeId : '';
  const type = typeId ? typeById.get(typeId) : undefined;
  const rows = (data?.entities ?? [])
    .filter((e) => !typeId || e.typeId === typeId)
    .slice(0, TIMELINE_ROWS);
  const total = (data?.entities ?? []).filter((e) => !typeId || e.typeId === typeId).length;

  return (
    <NodeViewWrapper className="embed-block" contentEditable={false}>
      <p className="mb-1.5 flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <CalendarRange className="size-4" /> Timeline{type ? `: ${type.name}` : ''}
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing dated to show yet.</p>
      ) : (
        <ol className="space-y-0.5 text-sm">
          {rows.map((entity) => (
            <li key={entity.id} className="flex gap-3">
              <span className="w-40 shrink-0 tabular-nums text-muted-foreground">
                {dates.date(entity.startDay ?? entity.endDay!)}
              </span>
              <Link to={`${base}/e/${entity.id}`} draggable={false}>
                {entity.name}
              </Link>
            </li>
          ))}
        </ol>
      )}
      <p className="mt-1.5 text-xs">
        <Link to={`${base}/timeline`} draggable={false}>
          {total > rows.length ? `All ${total} on the timeline` : 'Open the timeline'}
        </Link>
      </p>
    </NodeViewWrapper>
  );
}
