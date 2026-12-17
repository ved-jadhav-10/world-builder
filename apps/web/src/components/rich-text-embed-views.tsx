import {
  NodeViewContent,
  NodeViewWrapper,
  useEditorState,
  type NodeViewProps,
} from '@tiptap/react';
import { CalendarRange, Dices, EyeOff, Map as MapIcon, Variable } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import {
  chapterLabel,
  conditionOf,
  spoilerChapterId,
  spoilerRevealDay,
  wikiChapters,
  type RollLogEntry,
} from '@atlas/shared';
import { useMap } from '@/api/atlas-queries';
import { useTables } from '@/api/table-queries';
import { useVariables } from '@/api/variable-queries';
import { useTimeline } from '@/api/timeline-queries';
import { useAskingRoll } from '@/components/use-asking-roll';
import { RollResult } from '@/components/roll-panel';
import { DateField } from '@/components/date-field';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/inputs';
import { conditionState, unknownNote, valuesFromVariables } from '@/lib/conditions-ui';
import { rollerKind } from '@/lib/roll-helpers';
import { cn } from '@/lib/utils';
import { useManuscriptTree } from '@/lib/manuscript-tree';
import { useDates } from '@/lib/use-dates';
import { useWorld } from '@/lib/world-context';

/**
 * Whether the editor can be typed in right now. It is read live: a shared document's editor
 * starts locked while it connects and unlocks later, and a node view is not drawn again by that.
 */
function useIsEditable(editor: NodeViewProps['editor']): boolean {
  return useEditorState({ editor, selector: ({ editor: current }) => current.isEditable });
}

/**
 * A "reveal after chapter" or "reveal on a date" block. While writing it is labelled and has a
 * chapter or date picker; to anyone just reading (players, readers) it is plain content, since the
 * server has already decided: the reader wiki holds a chapter block back, and the server holds a
 * date block back from players and readers until the world's today (or the wiki reader's date)
 * reaches it.
 */
export function SpoilerBlockView(props: NodeViewProps) {
  const editable = useIsEditable(props.editor);
  if (!editable) {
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
  const dates = useDates();
  const chapters = useMemo(() => wikiChapters(tree.nodes), [tree.nodes]);
  const chapterId = spoilerChapterId(node);
  const revealDay = spoilerRevealDay(node);
  // A block switched to "on a date" has no date until one is picked, and stays hidden from
  // everyone but the GM meanwhile (the server treats `byDate` with no day as shut).
  const byDate = revealDay !== null || node.attrs.byDate === true;
  const chosen = chapters.find((chapter) => chapter.id === chapterId);
  const label = byDate
    ? revealDay === null
      ? 'Choose a date: until then only you can see this block'
      : `Shown from ${dates.date(revealDay)} (players: once today reaches it; wiki: once the reader's chapter does)`
    : chosen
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
          aria-label="Reveal this block"
          className="h-7 w-auto text-xs"
          value={byDate ? 'date' : 'chapter'}
          onChange={(event) =>
            event.target.value === 'date'
              ? updateAttributes({ byDate: true, revealDay: null, chapterId: '' })
              : updateAttributes({ byDate: false, revealDay: null })
          }
        >
          <option value="chapter">After a chapter</option>
          <option value="date">On an in-world date</option>
        </NativeSelect>
        {byDate ? (
          <DateField
            label="Reveal this block on"
            value={revealDay}
            onChange={(day) => updateAttributes({ byDate: true, revealDay: day })}
          />
        ) : (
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
            {chapterId && !chosen ? (
              <option value={chapterId}>A chapter that is gone</option>
            ) : null}
          </NativeSelect>
        )}
      </div>
      <NodeViewContent />
    </NodeViewWrapper>
  );
}

/**
 * A "Show only when…" block. The GM sees its condition (and can edit it), and whether it shows
 * right now with the variables as they are. Anyone else never has one: the server has already
 * taken it out or replaced it with its content, so this only draws for someone who can edit.
 */
export function ConditionalBlockView(props: NodeViewProps) {
  const editable = useIsEditable(props.editor);
  if (!editable) {
    return (
      <NodeViewWrapper>
        <NodeViewContent />
      </NodeViewWrapper>
    );
  }
  return <ConditionalBlockEditView {...props} />;
}

function ConditionalBlockEditView({ node, updateAttributes }: NodeViewProps) {
  const { world } = useWorld();
  const { data } = useVariables(world.id);
  const values = useMemo(() => valuesFromVariables(data?.variables), [data]);
  const condition = conditionOf(node);
  // Until the variables arrive nothing can be judged, so say nothing rather than call it unknown.
  const state = conditionState(condition, data ? values : new Map());
  const warning = data ? unknownNote(state.unknown) : '';
  return (
    <NodeViewWrapper
      className={cn('conditional-block', state.tone === 'hidden' && 'conditional-block-off')}
    >
      <div className="mb-1.5 space-y-1" contentEditable={false}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-primary">
            <Variable className="size-3.5" /> Show only when
          </span>
          <Input
            aria-label="Condition"
            className="h-7 min-w-48 flex-1 font-mono text-xs"
            value={condition}
            maxLength={300}
            spellCheck={false}
            placeholder="war_started and year >= 3"
            onChange={(event) => updateAttributes({ condition: event.target.value })}
          />
          {data ? (
            <span
              className={cn(
                'rounded px-1.5 py-0.5 text-xs',
                state.tone === 'shows' &&
                  'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
                state.tone === 'hidden' && 'bg-muted text-muted-foreground',
                (state.tone === 'error' || state.tone === 'empty') &&
                  'bg-destructive/10 text-destructive',
              )}
            >
              {state.tone === 'shows' || state.tone === 'hidden' ? state.label : 'Not working'}
            </span>
          ) : null}
        </div>
        {state.tone === 'error' || state.tone === 'empty' ? (
          <p className="text-xs text-destructive">{state.label}</p>
        ) : null}
        {warning ? <p className="text-xs text-amber-700 dark:text-amber-300">{warning}</p> : null}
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
 * A rollable table inside an article. The GM and players can roll (a player only a table shared
 * with them), so readers, commenters and previews see nothing. Rolling goes through the same
 * endpoints as the tables page (so it lands in the roll log) and the result is kept in this view
 * only: the article itself is never changed.
 */
export function TableRollEmbedView({ node }: NodeViewProps) {
  const { world, canEdit, audience, previewing } = useWorld();
  const roller = rollerKind({ role: world.role, audience, previewing, canEdit });
  return (
    // No box at all for anyone else, so the article reads as if the roller were not there.
    <NodeViewWrapper className={roller ? 'embed-block' : undefined} contentEditable={false}>
      {roller ? <TableRoller tableId={String(node.attrs.tableId ?? '')} roller={roller} /> : null}
    </NodeViewWrapper>
  );
}

function TableRoller({ tableId, roller }: { tableId: string; roller: 'gm' | 'player' }) {
  const { world, base } = useWorld();
  const { data: tables, isPending } = useTables(world.id);
  const asking = useAskingRoll(world.id);
  const [last, setLast] = useState<RollLogEntry | null>(null);
  // A GM's roll is private unless shown; a player's goes to the table unless kept to the GM.
  const [share, setShare] = useState(false);
  const table = tables?.find((t) => t.id === tableId);

  if (isPending) return <p className="text-sm text-muted-foreground">Loading the table…</p>;
  if (!table) {
    // A table kept from this player looks like one that is not there, and says nothing.
    if (roller === 'player') return null;
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Dices className="size-4" /> This table was deleted.
      </p>
    );
  }

  const roll = () =>
    asking.roll({
      tableId: table.id,
      visibility: roller === 'player' ? (share ? 'gm' : 'player') : share ? 'player' : 'gm',
      onRolled: setLast,
    });

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button size="sm" onClick={roll} disabled={asking.isPending || table.rowCount < 1}>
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
          {roller === 'gm' ? 'Show to the players' : 'Only the GM sees this roll'}
        </label>
      </div>
      {table.rowCount < 1 ? (
        <p className="text-xs text-muted-foreground">This table has no rows yet.</p>
      ) : null}
      {last ? (
        <div className="rounded-lg border bg-muted/40 p-3 text-sm" aria-live="polite">
          <RollResult entry={last} canSave={roller === 'gm'} />
        </div>
      ) : null}
      {asking.dialog}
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
