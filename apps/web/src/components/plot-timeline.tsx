import { CalendarClock, Maximize2, Route, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  describeSpan,
  formatDate,
  layoutTimeline,
  timelineLanes,
  TIMELINE_SIZE,
  type PlotBoard,
  type TimelineConnector,
  type UndatedReason,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useSetSceneDate } from '@/api/plot-queries';
import { useCalendar, useExtraCalendars } from '@/api/timeline-queries';
import { DateField } from '@/components/date-field';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Label, NativeSelect } from '@/components/ui/inputs';
import { MIN_ZOOM, usePanZoom } from '@/lib/use-pan-zoom';
import { cn } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

type Card = PlotBoard['cards'][number];

const VB_W = 1200;
const VB_H = 640;
/** A flashback line: the next card in the story happens earlier. */
const BACK_COLOR = '#d97706';

const REASON_HINT: Record<UndatedReason, string> = {
  'no-scene': 'No scene linked',
  'no-day': 'Scene has no in-world date',
};

// ---- Setting a scene's date ---------------------------------------------------------------------

/**
 * Sets the in-world date of a card's scene. It changes the manuscript, so it is its own step with
 * a plain warning rather than something a stray click could do.
 */
export function SceneDateDialog({ card, onClose }: { card: Card; onClose: () => void }) {
  const { world } = useWorld();
  const setDate = useSetSceneDate(world.id);
  const [day, setDay] = useState<number | null>(card.scene?.day ?? null);
  if (!card.sceneId || !card.scene) return null;
  const sceneId = card.sceneId;
  const changed = day !== card.scene.day;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title="Set in-world date"
        description={`This changes the date of the scene “${card.scene.title}” in your manuscript. Every card linked to that scene moves with it.`}
        className="max-w-lg"
      >
        <div className="space-y-1.5">
          <Label>In-world date of the scene</Label>
          <DateField label="In-world date of the scene" value={day} onChange={setDay} />
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!changed || setDate.isPending}
            onClick={() =>
              setDate.mutate(
                { sceneId, day },
                {
                  onSuccess: () => {
                    toast.success(day === null ? 'Scene date cleared' : 'Scene date set');
                    onClose();
                  },
                  onError: (e) => toast.error(errorMessage(e)),
                },
              )
            }
          >
            {day === null ? 'Clear the date' : 'Set the date'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- The timeline ------------------------------------------------------------------------------

/** A curved line between two cards, or a straight one down a stack. */
function connectorPath(c: TimelineConnector): string {
  if (c.x1 === c.x2) return `M ${c.x1} ${c.y1} L ${c.x2} ${c.y2}`;
  const bend = Math.max(24, Math.abs(c.x2 - c.x1) / 2);
  const dir = c.x2 > c.x1 ? 1 : -1;
  return `M ${c.x1} ${c.y1} C ${c.x1 + dir * bend} ${c.y1}, ${c.x2 - dir * bend} ${c.y2}, ${c.x2} ${c.y2}`;
}

export function PlotTimeline({
  board,
  storyOrder,
  onStoryOrder,
  calendarId,
  onCalendarId,
  onOpenCard,
}: {
  board: PlotBoard;
  storyOrder: boolean;
  onStoryOrder: (on: boolean) => void;
  calendarId: string | null;
  onCalendarId: (id: string | null) => void;
  onOpenCard: (id: string) => void;
}) {
  const { world, base, calendar: worldCalendar } = useWorld();
  const { data: saved } = useCalendar(world.id);
  const { data: extras = [] } = useExtraCalendars(world.id);
  const [dating, setDating] = useState<string | null>(null);

  // The world's own calendar, or one of its further calendars when the person chose one.
  const chosen = extras.find((c) => c.id === calendarId);
  const calendar = chosen?.definition ?? worldCalendar;
  const calendarName = chosen?.name ?? saved?.name ?? 'Default calendar';
  const dateText = (day: number) => formatDate(calendar, day);

  const layout = useMemo(() => layoutTimeline(board), [board]);
  const lanes = useMemo(() => timelineLanes(board), [board]);
  const cardById = useMemo(() => new Map(board.cards.map((c) => [c.id, c])), [board.cards]);
  const beatTitle = useMemo(() => new Map(board.beats.map((b) => [b.id, b.title])), [board.beats]);
  const threadById = useMemo(() => new Map(board.threads.map((t) => [t.id, t])), [board.threads]);

  const [svgEl, setSvgEl] = useState<SVGSVGElement | null>(null);
  const pan = usePanZoom(svgEl, VB_W, VB_H);
  const { setView } = pan;

  // The whole picture in view, never bigger than life size.
  const fit = () => ({
    x: 0,
    y: 0,
    k: Math.max(MIN_ZOOM / 2, Math.min(1, VB_W / layout.width, VB_H / layout.height)),
  });
  // Start fitted, and again when a different board is shown.
  useEffect(() => {
    setView(fit());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the board itself changes
  }, [board.id, setView]);

  const datingCard = dating ? (cardById.get(dating) ?? null) : null;
  const canvasLabel =
    `Timeline of ${board.name}: ${layout.datedCount} dated ${layout.datedCount === 1 ? 'card' : 'cards'} ` +
    `in ${board.threads.length} ${board.threads.length === 1 ? 'storyline' : 'storylines'}, left to right in in-world time` +
    (layout.undatedCount
      ? `, and ${layout.undatedCount} undated ${layout.undatedCount === 1 ? 'card' : 'cards'} in a tray on the left`
      : '') +
    '. Drag to pan, scroll or pinch to zoom. The same cards are listed under Timeline as a list.';

  const size = TIMELINE_SIZE;
  const stickyX = Math.max(8, -pan.view.x / pan.view.k + 8);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant={storyOrder ? 'default' : 'outline'}
          size="sm"
          aria-pressed={storyOrder}
          onClick={() => onStoryOrder(!storyOrder)}
          title="Draw lines between a storyline’s cards in the order the story tells them"
        >
          <Route /> Story order
        </Button>
        {extras.length > 0 ? (
          <NativeSelect
            aria-label="Write dates in"
            className="w-auto"
            value={chosen ? chosen.id : ''}
            onChange={(event) => onCalendarId(event.target.value || null)}
          >
            <option value="">{saved?.name ?? 'Default calendar'}</option>
            {extras.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {layout.datedCount} dated · {layout.undatedCount} undated
        </p>
      </div>

      {saved?.isDefault && !chosen ? (
        <p className="rounded-md border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
          Your world has no calendar of its own yet, so dates are written in a plain default one.{' '}
          <Link to={`${base}/settings/calendar`} className="underline">
            Set up the calendar
          </Link>
          .
        </p>
      ) : null}
      {layout.datedCount === 0 ? (
        <p className="rounded-md border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
          No card has a date yet. A card takes its date from its scene: link a scene to the card,
          then give the scene an in-world date. Cards without one wait in the Undated tray.
        </p>
      ) : null}

      <div className="relative hidden overflow-hidden rounded-xl border bg-card md:block">
        <svg
          ref={setSvgEl}
          role="group"
          aria-label={canvasLabel}
          viewBox={`0 0 ${VB_W} ${VB_H}`}
          className="block h-[64vh] min-h-96 w-full cursor-grab touch-none select-none active:cursor-grabbing"
          {...pan.handlers}
        >
          <defs>
            <marker
              id="plot-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
            </marker>
          </defs>
          <g transform={`translate(${pan.view.x} ${pan.view.y}) scale(${pan.view.k})`}>
            {/* Lane bands, with each storyline's name kept in view while panning sideways. */}
            {layout.lanes.map((lane, index) => {
              const thread = threadById.get(lane.threadId)!;
              const undated = lanes[index]!.undated.length;
              return (
                <g key={lane.threadId}>
                  <rect
                    x={0}
                    y={lane.y}
                    width={layout.width}
                    height={lane.height}
                    className={index % 2 === 0 ? 'fill-muted/40' : 'fill-transparent'}
                  />
                  <line
                    x1={0}
                    x2={layout.width}
                    y1={lane.y}
                    y2={lane.y}
                    className="stroke-border"
                    strokeWidth={1}
                  />
                  {layout.tray && undated > 0 ? (
                    <g>
                      <rect
                        x={layout.tray.x - 8}
                        y={lane.cardsTop - 6}
                        width={layout.tray.width + 16}
                        height={lane.height - size.laneLabelH + 2}
                        rx={8}
                        fill="none"
                        className="stroke-border"
                        strokeDasharray="5 4"
                      />
                      <text
                        x={layout.tray.x}
                        y={lane.y + size.laneLabelH - 10}
                        className="fill-muted-foreground text-[12px] font-medium"
                      >
                        Undated ({undated})
                        <title>
                          Cards with no linked scene, or whose scene has no in-world date. Link a
                          scene with a date to place them on the timeline.
                        </title>
                      </text>
                    </g>
                  ) : null}
                  <g transform={`translate(${stickyX} ${lane.y + 4}) scale(${1 / pan.view.k})`}>
                    <rect
                      x={-4}
                      y={0}
                      width={Math.min(260, thread.name.length * 9 + 28)}
                      height={22}
                      rx={6}
                      className="fill-card"
                      opacity={0.92}
                    />
                    <rect x={2} y={4} width={5} height={14} rx={2.5} fill={thread.color} />
                    <text x={14} y={16} className="fill-foreground text-[14px] font-semibold">
                      {thread.name.length > 26 ? `${thread.name.slice(0, 25)}…` : thread.name}
                    </text>
                  </g>
                </g>
              );
            })}

            {/* The time axis: a label and a faint guide for each day that has a card. */}
            <line
              x1={0}
              x2={layout.width}
              y1={size.axisH - 8}
              y2={size.axisH - 8}
              className="stroke-border"
              strokeWidth={1.5}
            />
            {layout.columns.map((column) => (
              <g key={column.day}>
                <line
                  x1={column.x}
                  x2={column.x}
                  y1={size.axisH - 8}
                  y2={layout.height}
                  className="stroke-border"
                  strokeDasharray="2 5"
                  opacity={0.7}
                />
                <text
                  x={column.x}
                  y={size.axisH - 16}
                  textAnchor="middle"
                  className="fill-foreground text-[13px] font-medium"
                >
                  {dateText(column.day)}
                </text>
              </g>
            ))}
            {layout.gaps
              .filter((gap) => gap.compressed)
              .map((gap) => (
                <g key={`${gap.fromDay}-${gap.toDay}`}>
                  <rect
                    x={gap.mid - 18}
                    y={size.axisH - 16}
                    width={36}
                    height={16}
                    className="fill-card"
                  />
                  <path
                    d={`M ${gap.mid - 8} ${size.axisH - 16} l -5 16 M ${gap.mid + 5} ${size.axisH - 16} l -5 16`}
                    className="stroke-muted-foreground"
                    strokeWidth={2}
                    fill="none"
                  />
                  <text
                    x={gap.mid}
                    y={size.axisH + 12}
                    textAnchor="middle"
                    className="fill-muted-foreground text-[11px]"
                  >
                    {describeSpan(calendar, gap.days)} later
                    <title>
                      {`${gap.days.toLocaleString('en-US')} days pass here. Long stretches are squeezed so the story stays on screen.`}
                    </title>
                  </text>
                </g>
              ))}

            {/* Story order: from each card to the next one the story tells, in its lane. */}
            {storyOrder
              ? layout.connectors.map((c) => {
                  const color = c.backwards
                    ? BACK_COLOR
                    : (threadById.get(layout.lanes[c.laneIndex]!.threadId)?.color ?? '#64748b');
                  return (
                    <path
                      key={`${c.fromId}-${c.toId}`}
                      d={connectorPath(c)}
                      fill="none"
                      stroke={color}
                      strokeWidth={2}
                      strokeDasharray={c.backwards ? '6 4' : undefined}
                      markerEnd="url(#plot-arrow)"
                      opacity={0.9}
                      pointerEvents="none"
                    />
                  );
                })
              : null}

            {layout.cards.map((placed) => {
              const card = cardById.get(placed.id)!;
              const thread = threadById.get(board.threads[placed.laneIndex]!.id)!;
              const reason =
                placed.day === null
                  ? (lanes[placed.laneIndex]!.undated.find((u) => u.card.id === card.id)?.reason ??
                    null)
                  : null;
              const when =
                placed.day !== null ? dateText(placed.day) : REASON_HINT[reason ?? 'no-scene'];
              return (
                <foreignObject
                  key={card.id}
                  x={placed.x}
                  y={placed.y}
                  width={placed.w}
                  height={placed.h}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (!pan.wasDrag()) onOpenCard(card.id);
                    }}
                    aria-label={`${card.title}. ${thread.name}, ${beatTitle.get(card.beatId) ?? ''}. ${placed.day !== null ? dateText(placed.day) : REASON_HINT[reason ?? 'no-scene']}.${storyOrder ? ` Number ${placed.storyIndex} in the story.` : ''}`}
                    title={card.scene ? `Scene: ${card.scene.title}` : 'Open this card'}
                    className={cn(
                      'flex h-full w-full cursor-pointer flex-col justify-between overflow-hidden rounded-md border border-l-4 bg-card px-2 py-1 text-left shadow-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
                      placed.day === null && 'border-dashed',
                    )}
                    style={{ borderLeftColor: card.color ?? thread.color }}
                  >
                    <span
                      className={cn(
                        'block text-[12px] font-medium leading-tight',
                        placed.day === null ? 'line-clamp-1' : 'line-clamp-2',
                      )}
                    >
                      {storyOrder ? (
                        <span className="mr-1 rounded bg-muted px-1 text-[10px] font-semibold">
                          {placed.storyIndex}
                        </span>
                      ) : null}
                      {card.title}
                    </span>
                    <span className="block truncate text-[10px] leading-tight text-muted-foreground">
                      {placed.day === null ? when : (card.scene?.title ?? '')}
                    </span>
                    <span className="block truncate text-[10px] font-medium uppercase leading-tight tracking-wide text-muted-foreground/80">
                      {beatTitle.get(card.beatId)}
                    </span>
                  </button>
                </foreignObject>
              );
            })}
          </g>
        </svg>
        <div className="absolute bottom-3 left-3 flex gap-1">
          <Button variant="outline" size="icon-sm" aria-label="Zoom in" onClick={pan.zoomIn}>
            <ZoomIn />
          </Button>
          <Button variant="outline" size="icon-sm" aria-label="Zoom out" onClick={pan.zoomOut}>
            <ZoomOut />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Fit everything in view"
            onClick={() => setView(fit())}
          >
            <Maximize2 />
          </Button>
        </div>
        {storyOrder ? (
          <p className="absolute bottom-3 right-3 max-w-64 rounded-md border bg-card/95 px-2 py-1 text-[11px] text-muted-foreground">
            Lines follow the story. A dashed amber line steps back in time, such as a flashback.
          </p>
        ) : null}
      </div>
      <p className="hidden text-xs text-muted-foreground md:block">
        Cards sit by the in-world date of their scene, in {calendarName}. Long stretches of time are
        squeezed and marked with a break. This view is read-only: open a card to change it, or use
        Set in-world date on a card with a scene.
      </p>

      {/* The same cards as a list: for screen readers, keyboards and phones. */}
      <div className="md:hidden">
        <TimelineList
          board={board}
          dateText={dateText}
          beatTitle={beatTitle}
          onOpenCard={onOpenCard}
          onSetDate={setDating}
        />
      </div>
      <details className="hidden rounded-xl border bg-card md:block">
        <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">
          Timeline as a list
        </summary>
        <div className="border-t p-4">
          <TimelineList
            board={board}
            dateText={dateText}
            beatTitle={beatTitle}
            onOpenCard={onOpenCard}
            onSetDate={setDating}
          />
        </div>
      </details>

      {datingCard ? (
        <SceneDateDialog key={datingCard.id} card={datingCard} onClose={() => setDating(null)} />
      ) : null}
    </div>
  );
}

// ---- The list version ---------------------------------------------------------------------------

function TimelineList({
  board,
  dateText,
  beatTitle,
  onOpenCard,
  onSetDate,
}: {
  board: PlotBoard;
  dateText: (day: number) => string;
  beatTitle: Map<string, string>;
  onOpenCard: (id: string) => void;
  onSetDate: (cardId: string) => void;
}) {
  const lanes = useMemo(() => timelineLanes(board), [board]);
  return (
    <div className="space-y-5">
      <h3 className="sr-only">Timeline as a list</h3>
      {lanes.map((lane) => {
        const thread = board.threads.find((t) => t.id === lane.threadId)!;
        return (
          <section key={lane.threadId} aria-label={thread.name} className="space-y-2">
            <h4 className="flex items-center gap-2 text-sm font-semibold">
              <span className="h-4 w-1.5 rounded-full" style={{ backgroundColor: thread.color }} />
              {thread.name}
            </h4>
            {lane.dated.length === 0 && lane.undated.length === 0 ? (
              <p className="text-sm text-muted-foreground">No cards in this storyline.</p>
            ) : null}
            {lane.dated.length > 0 ? (
              <ol className="space-y-1.5">
                {lane.dated.map((card) => (
                  <ListItem
                    key={card.id}
                    card={card}
                    when={dateText(card.scene!.day!)}
                    beat={beatTitle.get(card.beatId)}
                    onOpen={() => onOpenCard(card.id)}
                    onSetDate={() => onSetDate(card.id)}
                  />
                ))}
              </ol>
            ) : null}
            {lane.undated.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Undated
                </p>
                <ul className="space-y-1.5">
                  {lane.undated.map(({ card, reason }) => (
                    <ListItem
                      key={card.id}
                      card={card}
                      when={`${REASON_HINT[reason]}. ${
                        reason === 'no-scene'
                          ? 'Link a scene that has an in-world date.'
                          : 'Give the scene an in-world date.'
                      }`}
                      beat={beatTitle.get(card.beatId)}
                      onOpen={() => onOpenCard(card.id)}
                      onSetDate={() => onSetDate(card.id)}
                    />
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

function ListItem({
  card,
  when,
  beat,
  onOpen,
  onSetDate,
}: {
  card: Card;
  when: string;
  beat: string | undefined;
  onOpen: () => void;
  onSetDate: () => void;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border bg-card px-3 py-2 text-sm">
      <button type="button" onClick={onOpen} className="text-left font-medium hover:underline">
        {card.title}
      </button>
      <span className="text-muted-foreground">
        {when}
        {beat ? ` · ${beat}` : ''}
      </span>
      {card.sceneId ? (
        <Button variant="ghost" size="sm" className="ml-auto" onClick={onSetDate}>
          <CalendarClock /> Set in-world date
        </Button>
      ) : null}
    </li>
  );
}
