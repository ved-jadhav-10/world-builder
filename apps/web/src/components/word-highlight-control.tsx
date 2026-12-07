import type { Editor } from '@tiptap/react';
import { SpellCheck } from 'lucide-react';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import {
  buildHighlighter,
  findTerm,
  wordsOfNames,
  type HighlightCategory,
  type MentionIndexEntry,
} from '@atlas/shared';
import { useWordHighlights } from '@/api/word-check-queries';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { isTypingTarget } from '@/lib/shortcuts';
import { CATEGORY_LABELS } from '@/lib/word-breakdown';
import { readHighlightPref, readWatch, writeHighlightPref } from '@/lib/word-check-prefs';
import { wordHighlightKey, type WordHighlightSpec } from '@/lib/word-highlight';
import { useWorld } from '@/lib/world-context';

/** What each kind of mark means. The underline style differs too, so colour is not all there is. */
const LEGEND: { category: HighlightCategory; label: string; sample: string; hint: string }[] = [
  {
    category: 'avoid',
    label: CATEGORY_LABELS.avoid,
    sample: 'suddenly',
    hint: 'A word or phrase your Style Guide says to avoid.',
  },
  {
    category: 'watched',
    label: CATEGORY_LABELS.watched,
    sample: 'smirked',
    hint: 'Words you asked the Word check to watch.',
  },
  {
    category: 'crutch',
    label: CATEGORY_LABELS.crutch,
    sample: 'just',
    hint: 'Words that often pad or soften a sentence.',
  },
  {
    category: 'overused',
    label: CATEGORY_LABELS.overused,
    sample: 'lantern',
    hint: 'Used three or more times in this book.',
  },
  {
    category: 'adverb',
    label: CATEGORY_LABELS.adverb,
    sample: 'slowly',
    hint: 'Ends in -ly. A stronger verb often does the job.',
  },
  {
    category: 'repeat',
    label: CATEGORY_LABELS.repeat,
    sample: 'door',
    hint: 'The same word again within a few words.',
  },
];

interface Tip {
  term: string;
  category: HighlightCategory;
  lines: string[];
  top: number;
  left: number;
  /** A hover tip is a tooltip; the one at the cursor is announced as the cursor arrives. */
  source: 'hover' | 'caret';
}

const markAt = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>('[data-wc-term]') : null;

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgent);
const shortcutText = isMac ? '⌘⇧H' : 'Ctrl+Shift+H';

/**
 * A button for the scene editor that marks the words the Word check flags: overused words, crutch
 * words, adverbs, close repeats, the writer's watch list and the Style Guide's words to avoid.
 * The marks are decorations, so they are never saved or exported. Only the GM side has it, since
 * the word lists come from the manuscript.
 */
export function WordHighlightControl(props: {
  editor: Editor;
  sceneId: string;
  /** The world's entries, so a character's name is not marked as a close repeat. */
  names: MentionIndexEntry[];
  /** Open with marks on and the first use of this word selected. */
  focusWord: string | null;
}) {
  const { audience } = useWorld();
  return audience === 'gm' ? <Control {...props} /> : null;
}

function Control({
  editor,
  sceneId,
  names,
  focusWord,
}: {
  editor: Editor;
  sceneId: string;
  names: MentionIndexEntry[];
  focusWord: string | null;
}) {
  const { world, base } = useWorld();
  const [enabled, setEnabled] = useState(() => Boolean(focusWord) || readHighlightPref());
  const [tip, setTip] = useState<Tip | null>(null);
  const [watch] = useState(readWatch);
  const query = useWordHighlights(world.id, sceneId, watch.trim(), enabled);

  const ignore = useMemo(
    () => wordsOfNames(names.flatMap((entry) => [entry.name, ...entry.aliases])),
    [names],
  );
  const highlighter = useMemo(
    () =>
      query.data
        ? buildHighlighter({
            terms: query.data.terms,
            adverbs: true,
            closeRepeats: true,
            ignore,
            scopeLabel: query.data.scope.label,
          })
        : null,
    [query.data, ignore],
  );

  const toggle = () => {
    writeHighlightPref(!enabled);
    setEnabled(!enabled);
    if (enabled) setTip(null);
  };
  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) return;
    if (event.key.toLowerCase() !== 'h') return;
    const inEditor = editor.view.dom.contains(event.target as Node | null);
    if (!inEditor && isTypingTarget(event.target)) return;
    event.preventDefault();
    toggle();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onShortcut(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  // Hand the matcher to the editor's plugin, or take it away when the marks are off.
  useEffect(() => {
    if (editor.isDestroyed) return;
    editor.view.dispatch(
      editor.state.tr.setMeta(wordHighlightKey, { highlighter: enabled ? highlighter : null }),
    );
  }, [editor, enabled, highlighter]);

  // Coming from the breakdown: select and scroll to the first use of the word.
  const focused = useRef<string | null>(null);
  useEffect(() => {
    if (!focusWord || focused.current === focusWord || editor.isDestroyed) return;
    focused.current = focusWord;
    const found: { from: number; to: number }[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (found.length > 0) return false;
      if (!node.isTextblock) return true;
      const [hit] = findTerm(node.textBetween(0, node.content.size, undefined, ' '), focusWord);
      if (hit) found.push({ from: pos + 1 + hit.start, to: pos + 1 + hit.end });
      return false;
    });
    const [first] = found;
    if (!first) return;
    editor.commands.setTextSelection(first);
    const at = editor.view.domAtPos(first.from).node;
    const element = at instanceof Element ? at : at.parentElement;
    element?.scrollIntoView({ block: 'center' });
    // A keyboard on a phone would cover the scene, so only focus where there is a real one.
    if (editor.isEditable && !window.matchMedia('(pointer: coarse)').matches) {
      editor.commands.focus(null, { scrollIntoView: false });
    }
  }, [editor, focusWord]);

  // The note that says why a word is marked: on hover, tap, or when the cursor is in the word.
  useEffect(() => {
    if (!enabled || !highlighter) return;
    const dom = editor.view.dom;
    let showTimer: number | undefined;
    let hideTimer: number | undefined;

    const explain = (
      spec: WordHighlightSpec,
      rect: { bottom: number; left: number },
      source: Tip['source'],
    ) =>
      setTip({
        term: spec.term,
        category: spec.category,
        lines: highlighter.explain(spec),
        top: rect.bottom + 6,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 300)),
        source,
      });
    const specOf = (el: HTMLElement): WordHighlightSpec | null => {
      const { wcTerm, wcCategory } = el.dataset;
      return wcTerm && wcCategory
        ? { term: wcTerm, category: wcCategory as HighlightCategory }
        : null;
    };

    const onOver = (event: MouseEvent) => {
      const el = markAt(event.target);
      const spec = el && specOf(el);
      if (!el || !spec) return;
      window.clearTimeout(hideTimer);
      window.clearTimeout(showTimer);
      showTimer = window.setTimeout(() => explain(spec, el.getBoundingClientRect(), 'hover'), 200);
    };
    const onOut = (event: MouseEvent) => {
      if (!markAt(event.target)) return;
      window.clearTimeout(showTimer);
      hideTimer = window.setTimeout(
        () => setTip((now) => (now?.source === 'hover' ? null : now)),
        150,
      );
    };
    const onTap = (event: PointerEvent) => {
      const el = markAt(event.target);
      const spec = el && specOf(el);
      if (event.pointerType === 'touch' && el && spec) {
        explain(spec, el.getBoundingClientRect(), 'hover');
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTip(null);
    };
    const onSelection = () => {
      if (!editor.isFocused) return;
      const { from, to } = editor.state.selection;
      const marks = wordHighlightKey.getState(editor.state)?.decorations.find(from, to);
      const spec = marks?.[0]?.spec as WordHighlightSpec | undefined;
      if (!spec) return setTip((now) => (now?.source === 'caret' ? null : now));
      try {
        explain(spec, editor.view.coordsAtPos(from), 'caret');
      } catch {
        setTip(null);
      }
    };
    const onBlur = () => setTip((now) => (now?.source === 'caret' ? null : now));
    const onScroll = () => setTip(null);

    dom.addEventListener('mouseover', onOver);
    dom.addEventListener('mouseout', onOut);
    dom.addEventListener('pointerup', onTap);
    dom.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    editor.on('selectionUpdate', onSelection);
    editor.on('blur', onBlur);
    return () => {
      window.clearTimeout(showTimer);
      window.clearTimeout(hideTimer);
      dom.removeEventListener('mouseover', onOver);
      dom.removeEventListener('mouseout', onOut);
      dom.removeEventListener('pointerup', onTap);
      dom.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      editor.off('selectionUpdate', onSelection);
      editor.off('blur', onBlur);
    };
  }, [editor, enabled, highlighter]);

  const count = query.data?.terms.length ?? 0;
  const status = !enabled
    ? 'Marks are off.'
    : query.isError
      ? 'The word lists could not be loaded.'
      : !query.data
        ? 'Loading the word lists…'
        : `${count} ${count === 1 ? 'word or phrase' : 'words and phrases'} flagged, counted over ${query.data.scope.label}.`;

  return (
    <>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            variant={enabled ? 'outline' : 'ghost'}
            size="icon-sm"
            title={`Highlight overused words (${shortcutText})`}
            aria-pressed={enabled}
          >
            <SpellCheck />
            <span className="sr-only">Highlight overused words</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 space-y-3 p-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={enabled}
              onChange={toggle}
              className="size-4 accent-[var(--primary)]"
            />
            Highlight overused words
            <kbd className="ml-auto rounded border px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
              {shortcutText}
            </kbd>
          </label>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {status}
          </p>
          <ul className="space-y-1.5" aria-label="What the marks mean">
            {LEGEND.map((item) => (
              <li key={item.category} className="grid grid-cols-[6rem_1fr] items-baseline gap-2">
                <span className={`wc-hl wc-hl-${item.category} w-fit text-sm`}>{item.sample}</span>
                <span className="text-xs">
                  <span className="font-medium">{item.label}.</span>{' '}
                  <span className="text-muted-foreground">{item.hint}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            Only you see the marks; they are never saved in the scene or exported. Hover a word, or
            put the cursor in it, to see why. Add words to avoid in a Style Guide entry, and write
            <span className="whitespace-nowrap"> suddenly -&gt; at once </span>
            to show a suggestion. Words to watch are set on the{' '}
            <Link to={`${base}/word-check`} className="underline hover:text-foreground">
              Word check
            </Link>{' '}
            page.
          </p>
        </PopoverContent>
      </Popover>

      {tip && enabled && highlighter
        ? createPortal(
            <div
              role={tip.source === 'caret' ? 'status' : 'tooltip'}
              className="pointer-events-none fixed z-50 w-72 rounded-lg border bg-card p-3 text-sm shadow-xl"
              style={{ top: tip.top, left: tip.left }}
            >
              <p className="font-serif text-base font-semibold">
                <span className={`wc-hl wc-hl-${tip.category}`}>{tip.term}</span>
              </p>
              <ul className="mt-1 space-y-1">
                {tip.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
