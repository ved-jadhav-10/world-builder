import { useMemo, useState, type ReactNode } from 'react';
import type { DiffBlock, DocSegment, PartChange, RevisionComparison } from '@atlas/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Spinner } from '@/components/ui/misc';
import {
  emptyPick,
  hasPickable,
  pickSize,
  togglePart,
  togglePassage,
  type Ticks,
} from '@/lib/history-ticks';
import { cn } from '@/lib/utils';

/** Long runs of unchanged paragraphs fold into one line, keeping one for context each side. */
type Shown = { block: DiffBlock } | { folded: number };
function fold(blocks: DiffBlock[]): Shown[] {
  const out: Shown[] = [];
  let i = 0;
  while (i < blocks.length) {
    if (blocks[i]!.op !== 'same') {
      out.push({ block: blocks[i]! });
      i++;
      continue;
    }
    let end = i;
    while (end < blocks.length && blocks[end]!.op === 'same') end++;
    const before = i === 0 ? 0 : 1;
    const after = end === blocks.length ? 0 : 1;
    const hidden = end - i - before - after;
    if (hidden < 2) {
      for (let k = i; k < end; k++) out.push({ block: blocks[k]! });
    } else {
      for (let k = i; k < i + before; k++) out.push({ block: blocks[k]! });
      out.push({ folded: hidden });
      for (let k = end - after; k < end; k++) out.push({ block: blocks[k]! });
    }
    i = end;
  }
  return out;
}

const INS =
  'rounded-sm bg-emerald-100 text-emerald-900 no-underline dark:bg-emerald-950 dark:text-emerald-200';
const DEL = 'rounded-sm bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-200';

/** Paragraphs compared word by word: green comes back, struck through goes away. */
export function DiffView({ blocks }: { blocks: DiffBlock[] }) {
  const shown = useMemo(() => fold(blocks), [blocks]);
  return (
    <div className="space-y-2 text-sm leading-relaxed">
      {shown.map((item, index) =>
        'folded' in item ? (
          <p key={index} className="text-xs italic text-muted-foreground">
            … {item.folded} unchanged {item.folded === 1 ? 'paragraph' : 'paragraphs'}
          </p>
        ) : (
          <p key={index} className={cn(item.block.op === 'same' && 'text-muted-foreground')}>
            {item.block.parts.map((part, i) =>
              part.op === 'add' ? (
                <ins key={i} className={INS}>
                  {part.text}
                </ins>
              ) : part.op === 'del' ? (
                <del key={i} className={DEL}>
                  {part.text}
                </del>
              ) : (
                <span key={i}>{part.text}</span>
              ),
            )}
          </p>
        ),
      )}
    </div>
  );
}

const checkbox = 'mt-1 size-4 shrink-0 accent-primary';

/** The single values that differ (a title, a field), each with a box to bring it back. */
export function PartRows({
  parts,
  picked,
  onToggle,
  label,
  value,
}: {
  parts: PartChange[];
  picked: ReadonlySet<string>;
  onToggle: (key: string) => void;
  label: (key: string) => string;
  value: (key: string, value: unknown) => string;
}) {
  if (parts.length === 0) return null;
  return (
    <ul className="space-y-2">
      {parts.map((part) => (
        <li key={part.key}>
          <label
            className={cn(
              'flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2 text-sm',
              picked.has(part.key) ? 'border-primary bg-accent/40' : 'border-border',
            )}
          >
            <input
              type="checkbox"
              className={checkbox}
              checked={picked.has(part.key)}
              onChange={() => onToggle(part.key)}
              aria-label={`Bring back ${label(part.key)}`}
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{label(part.key)}</span>
              <span className="block break-words">
                <del className={DEL}>{value(part.key, part.current)}</del>{' '}
                <ins className={INS}>{value(part.key, part.old)}</ins>
              </span>
            </span>
          </label>
        </li>
      ))}
    </ul>
  );
}

/** The text as unchanged runs and numbered changes, each change with a box to bring it back. */
export function SegmentsPicker({
  segments,
  picked,
  onToggle,
}: {
  segments: DocSegment[];
  picked: ReadonlySet<number>;
  onToggle: (index: number) => void;
}) {
  return (
    <div className="space-y-2 text-sm leading-relaxed">
      {segments.map((segment, at) => {
        if (segment.kind === 'same') {
          // One paragraph of context beside each change; the rest folds away.
          const before = at === 0 ? 0 : 1;
          const after = at === segments.length - 1 ? 0 : 1;
          const hidden = segment.texts.length - before - after;
          const shown =
            hidden < 2
              ? segment.texts.map((text) => ({ text }))
              : [
                  ...segment.texts.slice(0, before).map((text) => ({ text })),
                  { folded: hidden },
                  ...segment.texts.slice(segment.texts.length - after).map((text) => ({ text })),
                ];
          return (
            <div key={at} className="space-y-2">
              {shown.map((item, i) =>
                'folded' in item ? (
                  <p key={i} className="text-xs italic text-muted-foreground">
                    … {item.folded} unchanged {item.folded === 1 ? 'paragraph' : 'paragraphs'}
                  </p>
                ) : (
                  <p key={i} className="text-muted-foreground">
                    {item.text}
                  </p>
                ),
              )}
            </div>
          );
        }
        const on = picked.has(segment.index);
        return (
          <label
            key={at}
            className={cn(
              'flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2',
              on ? 'border-primary bg-accent/40' : 'border-border',
            )}
          >
            <input
              type="checkbox"
              className={checkbox}
              checked={on}
              onChange={() => onToggle(segment.index)}
              aria-label="Bring this passage back"
            />
            <span className="min-w-0 flex-1">
              {segment.formatOnly ? (
                <span className="mb-1 block text-xs italic text-muted-foreground">
                  The words are the same; the formatting is what differs.
                </span>
              ) : null}
              <DiffView blocks={segment.blocks} />
            </span>
          </label>
        );
      })}
    </div>
  );
}

/**
 * A version's comparison with boxes to pick what to bring back, and the button that does it.
 * Used for one entry or scene; the chapter view assembles the same pieces for several scenes.
 */
export function PartsPanel({
  comparison,
  pending,
  label,
  value,
  onApply,
  extra,
}: {
  comparison: RevisionComparison | undefined;
  pending: boolean;
  label: (key: string) => string;
  value: (key: string, value: unknown) => string;
  onApply: (pick: { base: string; hunks: number[]; parts: string[] }) => Promise<unknown>;
  extra?: ReactNode;
}) {
  const [picked, setPicked] = useState<Ticks>(emptyPick);
  if (!comparison) {
    return (
      <div className="flex justify-center py-6">
        <Spinner />
      </div>
    );
  }
  const count = pickSize(picked);
  return (
    <div className="space-y-4">
      {extra}
      {!hasPickable(comparison) ? (
        <p className="text-sm text-muted-foreground">
          This version reads the same as what you have now.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Tick what to bring back. Everything else stays as it is now.{' '}
            <ins className={cn(INS, 'px-1')}>Green</ins> comes back,{' '}
            <del className={cn(DEL, 'px-1')}>struck through</del> goes away.
          </p>
          <PartRows
            parts={comparison.parts}
            picked={picked.parts}
            onToggle={(key) => setPicked((p) => togglePart(p, key))}
            label={label}
            value={value}
          />
          <SegmentsPicker
            segments={comparison.segments}
            picked={picked.hunks}
            onToggle={(index) => setPicked((p) => togglePassage(p, index))}
          />
          <div className="sticky bottom-0 flex items-center justify-between gap-2 border-t bg-card pt-3">
            <span className="text-xs text-muted-foreground">
              {count === 0 ? 'Nothing ticked yet' : `${count} ticked`}
            </span>
            <ConfirmDialog
              trigger={
                <Button size="sm" disabled={count === 0 || pending}>
                  Bring back what is ticked
                </Button>
              }
              title="Bring back what you ticked?"
              description="Only those parts change. What you have now is kept as a version first, so you can come back to it."
              confirmLabel="Bring back"
              destructive={false}
              onConfirm={() =>
                onApply({
                  base: comparison.base,
                  hunks: [...picked.hunks],
                  parts: [...picked.parts],
                })
              }
            />
          </div>
        </>
      )}
    </div>
  );
}
