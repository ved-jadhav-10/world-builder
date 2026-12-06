import { Maximize2, Tag as TagIcon, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { layoutGraph, type WikiGraph, type WikiGraphEdge } from '@atlas/shared';
import { EntityIcon } from '@/components/entity-icon';
import { Button } from '@/components/ui/button';
import { usePanZoom } from '@/lib/use-pan-zoom';
import { cn } from '@/lib/utils';

/*
 * The relationship graph on the reader wiki: read-only, no editing and no links into the app.
 * It is drawn like the app's graph (same layout, same pan and zoom) but sized to the screen: the
 * layout fills whatever shape the picture has, and labels, dots and lines keep their size on the
 * screen however narrow it is, so it is as readable at 390 px as on a desktop.
 */

const VB_W = 1000;
const FALLBACK_COLOR = '#64748b';
/** Screen pixels to keep clear round the picture, for the names at its edge. */
const LABEL_ROOM = 45;

/** The picture's size on the screen, in pixels; null until it has been measured. */
function useSize(element: Element | null) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    if (!element) return;
    const measure = () => {
      const box = element.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) setSize({ width: box.width, height: box.height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return size;
}

const toggle = (set: Set<string>, id: string) => {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
};

export function WikiGraphView({
  data,
  href,
  onOpen,
}: {
  data: WikiGraph;
  /** The address of an entry's article. */
  href: (entryId: string) => string;
  /** Goes to an entry's article (a click on the picture). */
  onOpen: (entryId: string) => void;
}) {
  const [svgEl, setSvgEl] = useState<SVGSVGElement | null>(null);
  const size = useSize(svgEl);
  // View box units per screen pixel; sizes below are in pixels times this.
  const unit = size ? VB_W / size.width : 1;
  // The layout takes the shape of the screen, in steps so a small resize does not redraw it.
  const vbH = size
    ? Math.min(1800, Math.max(500, Math.round((VB_W * size.height) / size.width / 50) * 50))
    : 700;
  const pan = usePanZoom(svgEl, VB_W, vbH);

  const [hiddenLinks, setHiddenLinks] = useState<Set<string>>(new Set());
  const [labels, setLabels] = useState(false);
  const [hoverId, setHoverId] = useState<string | null>(null);

  const typeByKey = useMemo(
    () => new Map(data.types.map((type) => [type.key, type])),
    [data.types],
  );
  const byId = useMemo(() => new Map(data.nodes.map((node) => [node.id, node])), [data.nodes]);
  const linkTypes = useMemo(() => {
    const seen = new Map<string, { label: string; count: number }>();
    for (const edge of data.edges) {
      const known = seen.get(edge.typeId);
      seen.set(edge.typeId, { label: edge.label, count: (known?.count ?? 0) + 1 });
    }
    return [...seen.entries()].sort((a, b) => b[1].count - a[1].count);
  }, [data.edges]);

  // The picture after the link-type filter; an entry with no link left is not drawn.
  const shown = useMemo(() => {
    const edges = data.edges.filter((edge) => !hiddenLinks.has(edge.typeId));
    const touched = new Set(edges.flatMap((edge) => [edge.sourceId, edge.targetId]));
    return { edges, nodes: data.nodes.filter((node) => touched.has(node.id)) };
  }, [data, hiddenLinks]);

  const placed = useMemo(() => {
    // The layout keeps its own small margin; add room for the names, which hang half a label
    // either side of a dot, so those at the edge are not cut off on a narrow screen.
    const pad = Math.max(0, LABEL_ROOM * unit - 60);
    const positions = layoutGraph(shown.nodes, shown.edges, {
      width: VB_W - pad * 2,
      height: vbH - pad * 2,
    });
    return new Map(positions.map((p) => [p.id, { ...p, x: p.x + pad, y: p.y + pad }]));
  }, [shown, vbH, unit]);

  const neighbours = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const edge of shown.edges) {
      map.set(edge.sourceId, (map.get(edge.sourceId) ?? new Set()).add(edge.targetId));
      map.set(edge.targetId, (map.get(edge.targetId) ?? new Set()).add(edge.sourceId));
    }
    return map;
  }, [shown]);
  const lit = (id: string) =>
    hoverId === null || id === hoverId || neighbours.get(hoverId)?.has(id) === true;

  // For the list under the picture: each entry's links, read from its own side.
  const listed = useMemo(() => {
    const links = new Map<string, { edge: WikiGraphEdge; otherId: string; label: string }[]>();
    for (const edge of data.edges) {
      const out = links.get(edge.sourceId) ?? [];
      out.push({ edge, otherId: edge.targetId, label: edge.label });
      links.set(edge.sourceId, out);
      const back = links.get(edge.targetId) ?? [];
      back.push({ edge, otherId: edge.sourceId, label: edge.inverseLabel });
      links.set(edge.targetId, back);
    }
    return links;
  }, [data.edges]);

  const fontSize = 12 * unit;
  const shorten = (name: string) => (name.length > 22 ? `${name.slice(0, 21)}…` : name);

  return (
    <div className="space-y-3">
      <div className="relative overflow-hidden rounded-xl border bg-card">
        <svg
          ref={setSvgEl}
          role="img"
          aria-label={`Connections between ${shown.nodes.length} entries, ${shown.edges.length} links. The same links are listed below the picture.`}
          viewBox={`0 0 ${VB_W} ${vbH}`}
          className="block h-[70vh] min-h-96 w-full cursor-grab touch-none select-none active:cursor-grabbing"
          {...pan.handlers}
        >
          <g transform={`translate(${pan.view.x} ${pan.view.y}) scale(${pan.view.k})`}>
            {shown.edges.map((edge) => {
              const a = placed.get(edge.sourceId);
              const b = placed.get(edge.targetId);
              if (!a || !b) return null;
              const on = hoverId === null || edge.sourceId === hoverId || edge.targetId === hoverId;
              return (
                <g key={edge.id} opacity={on ? 1 : 0.12}>
                  <line
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke="currentColor"
                    strokeOpacity={0.35}
                    strokeWidth={1.5 * unit}
                    strokeDasharray={edge.timed ? `${5 * unit} ${4 * unit}` : undefined}
                  />
                  {labels || (on && hoverId !== null) ? (
                    <text
                      x={(a.x + b.x) / 2}
                      y={(a.y + b.y) / 2 - 3 * unit}
                      textAnchor="middle"
                      fontSize={fontSize * 0.9}
                      className="fill-muted-foreground"
                    >
                      {edge.label}
                    </text>
                  ) : null}
                </g>
              );
            })}
            {shown.nodes.map((node) => {
              const p = placed.get(node.id);
              if (!p) return null;
              const color = typeByKey.get(node.typeKey)?.color ?? FALLBACK_COLOR;
              const r = (6 + Math.min(8, Math.sqrt(node.degree) * 1.6)) * unit;
              return (
                <g
                  key={node.id}
                  transform={`translate(${p.x} ${p.y})`}
                  opacity={lit(node.id) ? 1 : 0.18}
                  className="cursor-pointer outline-none"
                  role="link"
                  tabIndex={0}
                  aria-label={`${node.name}, ${node.degree} ${node.degree === 1 ? 'link' : 'links'}. Read the article.`}
                  onPointerEnter={() => setHoverId(node.id)}
                  onPointerLeave={() => setHoverId(null)}
                  onFocus={() => setHoverId(node.id)}
                  onBlur={() => setHoverId(null)}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!pan.wasDrag()) onOpen(node.id);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onOpen(node.id);
                    }
                  }}
                >
                  {/* A larger invisible circle, so a finger can hit it. */}
                  <circle r={r + 8 * unit} fill="transparent" />
                  <circle r={r} fill={color} stroke="var(--card)" strokeWidth={2 * unit} />
                  <text
                    y={r + fontSize * 1.15}
                    textAnchor="middle"
                    fontSize={fontSize}
                    className="fill-foreground"
                    paintOrder="stroke"
                    stroke="var(--card)"
                    strokeWidth={3 * unit}
                  >
                    {shorten(node.name)}
                  </text>
                </g>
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
          <Button variant="outline" size="icon-sm" aria-label="Reset the view" onClick={pan.reset}>
            <Maximize2 />
          </Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        Drag to move, pinch or scroll to zoom, tap a name to read about it.
        {data.truncated ? ' More is connected than fits, so this shows the best-connected.' : ''}
      </p>

      <div
        className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm"
        aria-label="Entry types"
      >
        {data.types.map((type) => (
          <span key={type.key} className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full" style={{ backgroundColor: type.color }} />
            {type.name}
          </span>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5" aria-label="Kinds of link">
        {linkTypes.map(([typeId, { label, count }]) => {
          const off = hiddenLinks.has(typeId);
          return (
            <button
              key={typeId}
              type="button"
              aria-pressed={!off}
              onClick={() => setHiddenLinks((s) => toggle(s, typeId))}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors',
                off ? 'text-muted-foreground line-through opacity-60' : 'bg-card hover:bg-muted',
              )}
            >
              {label} <span className="tabular-nums opacity-60">{count}</span>
            </button>
          );
        })}
        <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={labels}
            onChange={(event) => setLabels(event.target.checked)}
            className="size-4 accent-primary"
          />
          <TagIcon className="size-3.5" /> Label every link
        </label>
      </div>
      <p className="text-xs text-muted-foreground">
        {shown.nodes.length} {shown.nodes.length === 1 ? 'entry' : 'entries'}, {shown.edges.length}{' '}
        {shown.edges.length === 1 ? 'link' : 'links'}. A dashed line is a link that holds only for a
        time.
      </p>

      <details className="rounded-lg border bg-card p-3 text-sm">
        <summary className="cursor-pointer font-medium">See the connections as a list</summary>
        <ul className="mt-3 space-y-3">
          {data.nodes.map((node) => {
            const type = typeByKey.get(node.typeKey);
            return (
              <li key={node.id}>
                <Link
                  to={href(node.id)}
                  className="inline-flex items-center gap-2 font-serif text-lg hover:text-primary"
                >
                  {type ? <EntityIcon icon={type.icon} color={type.color} /> : null}
                  {node.name}
                </Link>
                <ul className="mt-0.5 space-y-0.5 pl-6">
                  {(listed.get(node.id) ?? []).map(({ edge, otherId, label }) => (
                    <li key={edge.id}>
                      <span className="text-muted-foreground">{label}</span>{' '}
                      <Link
                        to={href(otherId)}
                        className="font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
                      >
                        {byId.get(otherId)?.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      </details>
    </div>
  );
}
