import { EditorContent, useEditor, type Editor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Placeholder } from '@tiptap/extensions';
import {
  ChevronDown,
  CircleAlert,
  Cloud,
  CloudCheck,
  History,
  LoaderCircle,
  Maximize2,
  MessageSquare,
  Minimize2,
  PanelRight,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import {
  buildMentionMatcher,
  countWords,
  type LabelledLink,
  type NodeUpdateInput,
  type RichTextDoc,
  type Scene,
  type SceneRevisionContent,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import {
  useMentionIndex,
  useRestoreEpoch,
  useSaveSceneBody,
  useScene,
  useUpdateNode,
} from '@/api/manuscript-queries';
import { CodexPanel } from '@/components/codex-panel';
import { DateField } from '@/components/date-field';
import { EntityIcon } from '@/components/entity-icon';
import { EntityPicker } from '@/components/entity-picker';
import { CommentsDialog } from '@/components/comments-dialog';
import { HandoutsPanel } from '@/components/handouts-panel';
import { LinksField } from '@/components/field-lists';
import { HistoryDialog } from '@/components/history-dialog';
import { MentionHoverLayer } from '@/components/mention-hover-layer';
import { WordHighlightControl } from '@/components/word-highlight-control';
import { WritingChip } from '@/components/writing-chip';
import { Toolbar } from '@/components/rich-text-editor';
import { Button } from '@/components/ui/button';
import { Input, Label, Textarea } from '@/components/ui/inputs';
import { EmptyState, PageSpinner } from '@/components/ui/misc';
import { ancestorTitles, useManuscriptTree } from '@/lib/manuscript-tree';
import { CommentBubble } from '@/components/comment-bubble';
import { CommentAnchors } from '@/lib/comment-anchors';
import { MentionHighlight, mentionHighlightKey } from '@/lib/mention-highlight';
import { sceneBlocks } from '@/lib/revision-text';
import { useCommentAnchors } from '@/lib/use-comment-anchors';
import { useDebounced } from '@/lib/use-debounced';
import { WordHighlight } from '@/lib/word-highlight';
import { useDates } from '@/lib/use-dates';
import { cn } from '@/lib/utils';
import { bodyKey, remoteChange } from '@/lib/scene-remote';
import { useWorld } from '@/lib/world-context';

const AUTOSAVE_DELAY_MS = 1000;
type SaveStatus = 'saved' | 'pending' | 'saving' | 'error';

export function ScenePage() {
  const { sceneId = '' } = useParams();
  // Bumped after a version is restored, so the editor starts again from the restored text.
  const [restored, setRestored] = useState(0);
  const { world } = useWorld();
  const query = useScene(world.id, sceneId);
  // Bumped when the chapter this scene is in is restored from the contents.
  const epoch = useRestoreEpoch(world.id);

  if (query.isPending) return <PageSpinner />;
  if (query.isError) {
    return <EmptyState title="Scene not found">It may have been deleted.</EmptyState>;
  }
  return (
    <SceneWorkspace
      key={`${query.data.id}:${restored}:${epoch}`}
      scene={query.data}
      onRestored={() => setRestored((n) => n + 1)}
    />
  );
}

function SaveIndicator({ status }: { status: SaveStatus }) {
  const states: Record<SaveStatus, [ReactNode, string]> = {
    saved: [<CloudCheck key="i" />, 'Saved'],
    pending: [<Cloud key="i" />, 'Unsaved'],
    saving: [<LoaderCircle key="i" className="animate-spin" />, 'Saving…'],
    error: [<CircleAlert key="i" className="text-destructive" />, 'Not saved'],
  };
  const [icon, label] = states[status];
  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs text-muted-foreground [&_svg]:size-3.5"
      aria-live="polite"
    >
      {icon}
      {label}
    </span>
  );
}

/** Picks an entity for a scene's POV or location, showing the current choice as a chip. */
function EntityField({
  label,
  value,
  onChange,
  disabled,
  names,
}: {
  label: string;
  value: string | null;
  onChange: (id: string | null) => void;
  disabled: boolean;
  names: Map<string, { name: string; typeId: string }>;
}) {
  const { typeById } = useWorld();
  const current = value ? names.get(value) : undefined;
  const type = current ? typeById.get(current.typeId) : undefined;
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className="flex items-center gap-1">
        <EntityPicker
          onSelect={(entity) => onChange(entity.id)}
          trigger={
            <button
              type="button"
              disabled={disabled}
              className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md border border-input bg-card px-3 text-left text-sm hover:bg-muted disabled:opacity-50"
            >
              {current ? (
                <>
                  <EntityIcon icon={type?.icon ?? 'file-text'} color={type?.color} />
                  <span className="truncate">{current.name}</span>
                </>
              ) : (
                <span className="text-muted-foreground">Choose…</span>
              )}
            </button>
          }
        />
        {value && !disabled ? (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => onChange(null)}
            title={`Clear ${label.toLowerCase()}`}
          >
            <X />
            <span className="sr-only">Clear {label.toLowerCase()}</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

const isHttpLink = (url: string) => /^https?:\/\/\S+$/i.test(url);

/**
 * The scene's soundtrack: the same labelled links an entry has, with the same in-app player. It
 * saves a moment after typing stops, and only links that are complete addresses are kept.
 */
function SceneSoundtrack({
  links: saved,
  disabled,
  onSave,
}: {
  links: LabelledLink[];
  disabled: boolean;
  onSave: (links: LabelledLink[]) => void;
}) {
  const [links, setLinks] = useState<LabelledLink[]>(saved);
  const clean = (list: LabelledLink[]) =>
    list
      .map((link) => ({ label: link.label.trim(), url: link.url.trim() }))
      .filter((link) => isHttpLink(link.url));
  const lastSaved = useRef(JSON.stringify(saved));
  const latest = useRef(links);
  const settled = useDebounced(links, 800);

  const flush = useEffectEvent(() => {
    const json = JSON.stringify(clean(latest.current));
    if (json === lastSaved.current) return;
    lastSaved.current = json;
    onSave(clean(latest.current));
  });
  useEffect(() => {
    latest.current = links;
  });
  useEffect(() => flush(), [settled]);
  useEffect(() => () => flush(), []);

  return (
    <div className="space-y-1.5">
      <Label>Soundtrack</Label>
      <LinksField id="scene-soundtrack" value={links} onChange={setLinks} disabled={disabled} />
      <p className="text-xs text-muted-foreground">
        Music for this scene. A link to a track or playlist on YouTube, Spotify or SoundCloud plays
        here when you press play.
      </p>
    </div>
  );
}

function SceneWorkspace({ scene, onRestored }: { scene: Scene; onRestored: () => void }) {
  const { world, canEdit, base } = useWorld();
  // The Word check's breakdown links here with the word to find.
  const focusWord = useSearchParams()[0].get('word');
  const dates = useDates();
  const { tree } = useManuscriptTree();
  const { data: index = [] } = useMentionIndex(world.id);
  const saveBody = useSaveSceneBody(world.id, scene.id);
  const updateNode = useUpdateNode(world.id);

  const [status, setStatus] = useState<SaveStatus>('saved');
  const [words, setWords] = useState(scene.wordCount);
  const [focusMode, setFocusMode] = useState(false);
  const [codexOpen, setCodexOpen] = useState(false);
  const [codexEntityId, setCodexEntityId] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [musicOpen, setMusicOpen] = useState(false);
  const [title, setTitle] = useState(scene.title);
  const historyBlocks = useCallback(
    (content: unknown) => sceneBlocks(content as SceneRevisionContent),
    [],
  );

  // ---- Mention highlighting -------------------------------------------------
  const indexById = useMemo(() => new Map(index.map((e) => [e.id, e])), [index]);
  const matcher = useMemo(() => buildMentionMatcher(index), [index]);

  // ---- Autosave ---------------------------------------------------------------
  // Saves run one at a time, in order; the latest document always wins.
  const latestDoc = useRef<RichTextDoc | null>(scene.body);
  const dirty = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const queue = useRef<Promise<void>>(Promise.resolve());
  // The text this tab loaded or last saved, to tell a change made elsewhere from our own save.
  const known = useRef(bodyKey(scene.body));
  const sending = useRef(0);
  // The scene was changed elsewhere while this tab had unsaved text: nothing is saved until the
  // writer chooses, so neither version is overwritten without a say.
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  const held = useRef(false);

  const flush = useEffectEvent(() => {
    window.clearTimeout(timer.current);
    if (!dirty.current || held.current) return queue.current;
    dirty.current = false;
    const doc = latestDoc.current;
    setStatus('saving');
    sending.current += 1;
    known.current = bodyKey(doc);
    queue.current = queue.current.then(async () => {
      try {
        await saveBody.mutateAsync(doc, {
          onSuccess: (saved) => {
            known.current = bodyKey(saved.body);
          },
        });
        sending.current -= 1;
        setStatus(dirty.current ? 'pending' : 'saved');
      } catch (error) {
        sending.current -= 1;
        dirty.current = true;
        setStatus('error');
        toast.error(`Scene not saved: ${errorMessage(error)}`);
      }
    });
    return queue.current;
  });

  // The history dialog is opened from an event handler, which can't use the effect event itself.
  const flushRef = useRef<() => Promise<void> | void>(() => undefined);
  useEffect(() => {
    flushRef.current = () => flush();
  });

  const onDocChange = useEffectEvent((editor: Editor) => {
    latestDoc.current = editor.isEmpty ? null : (editor.getJSON() as RichTextDoc);
    setWords(countWords(editor.getText({ blockSeparator: '\n' })));
    dirty.current = true;
    setStatus('pending');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), AUTOSAVE_DELAY_MS);
  });

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        link: { openOnClick: false, autolink: true },
      }),
      Placeholder.configure({ placeholder: 'Begin the scene…' }),
      MentionHighlight,
      CommentAnchors,
      WordHighlight,
    ],
    content: (scene.body ?? undefined) as JSONContent | undefined,
    editable: canEdit,
    editorProps: {
      attributes: { class: 'prose-ink prose-manuscript min-h-[55vh] px-6 py-8 sm:px-12' },
    },
  });

  useEffect(() => {
    const onUpdate = ({ editor: e }: { editor: Editor }) => onDocChange(e);
    editor.on('update', onUpdate);
    return () => {
      editor.off('update', onUpdate);
    };
  }, [editor]);

  // ---- Changes made elsewhere ------------------------------------------------
  // The scene is fetched again when a restore elsewhere says so (see use-world-events.ts). If its
  // text now differs from what this tab loaded or saved: with nothing unsaved here, start again
  // from it; with unsaved text, keep the writer's text, stop saving, and ask which to keep.
  const checkRemote = useEffectEvent(() => {
    const change = remoteChange(known.current, scene.body, dirty.current || sending.current > 0);
    if (change === 'reload') onRestored();
    else if (change === 'ask') {
      held.current = true;
      setChangedElsewhere(true);
    }
  });
  useEffect(() => checkRemote(), [scene.body]);

  /** Drops the unsaved text here and shows the other version. */
  const loadTheirs = () => {
    window.clearTimeout(timer.current);
    dirty.current = false;
    held.current = false;
    onRestored();
  };
  /** Keeps the text here, and saves it over the other version. */
  const keepMine = () => {
    held.current = false;
    dirty.current = true;
    setChangedElsewhere(false);
    void flushRef.current();
  };

  // Passages the open comment threads are about get a highlight (comments are for the GM side).
  useCommentAnchors(editor, canEdit ? { kind: 'scene', id: scene.id } : undefined);

  // Highlight with the current names; re-runs when entities are added or renamed.
  useEffect(() => {
    if (!editor.isDestroyed) {
      editor.view.dispatch(editor.state.tr.setMeta(mentionHighlightKey, matcher));
    }
  }, [editor, matcher]);

  // Save on leave, Ctrl/Cmd+S, and warn before closing the tab with unsaved text.
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      // Saving on purpose is choosing to keep this text.
      if (held.current) keepMine();
      else void flush();
    }
    if (event.key === 'Escape' && focusMode) setFocusMode(false);
  });
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => onKeyDown(e);
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (dirty.current) e.preventDefault();
    };
    window.addEventListener('keydown', keydown);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('keydown', keydown);
      window.removeEventListener('beforeunload', beforeUnload);
      // Leaving the page never throws writing away, even with a choice still open.
      held.current = false;
      void flush();
    };
  }, []);

  // ---- Metadata ---------------------------------------------------------------
  const saveMeta = (input: NodeUpdateInput) =>
    updateNode.mutate({ id: scene.id, ...input }, { onError: (e) => toast.error(errorMessage(e)) });

  const commitTitle = () => {
    const trimmed = title.trim();
    if (!trimmed) return setTitle(scene.title);
    if (trimmed !== scene.title) saveMeta({ title: trimmed });
  };

  const node = tree.byId.get(scene.id);
  const breadcrumb = node ? ancestorTitles(tree, node) : [];
  const names = useMemo(
    () => new Map(index.map((e) => [e.id, { name: e.name, typeId: e.typeId }])),
    [index],
  );
  const openInCodex = (entityId: string) => {
    setCodexEntityId(entityId);
    setCodexOpen(true);
  };

  return (
    <div
      className={cn('grid gap-6', codexOpen && !focusMode && 'xl:grid-cols-[minmax(0,1fr)_340px]')}
    >
      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Link
            to={`${base}/manuscript`}
            className="text-xs text-muted-foreground hover:text-foreground lg:hidden"
          >
            ← Contents
          </Link>
          <p className="min-w-0 truncate text-xs text-muted-foreground">{breadcrumb.join(' › ')}</p>
          <div className="ml-auto flex items-center gap-1">
            <span className="mr-2 text-xs tabular-nums text-muted-foreground">
              {words.toLocaleString()} {words === 1 ? 'word' : 'words'}
            </span>
            <WordHighlightControl
              editor={editor}
              sceneId={scene.id}
              names={index}
              focusWord={focusWord}
            />
            {canEdit ? <WritingChip /> : null}
            {canEdit ? <SaveIndicator status={status} /> : null}
            <Button
              variant={codexOpen ? 'outline' : 'ghost'}
              size="icon-sm"
              className="ml-2"
              title="Codex panel"
              aria-pressed={codexOpen}
              onClick={() => setCodexOpen((open) => !open)}
            >
              <PanelRight />
              <span className="sr-only">Toggle Codex panel</span>
            </Button>
            {canEdit ? (
              <CommentsDialog
                subject={{ kind: 'scene', id: scene.id }}
                trigger={(count) => (
                  <Button variant="ghost" size="icon-sm" title="Comments">
                    <MessageSquare />
                    <span className="sr-only">Comments{count > 0 ? ` (${count} open)` : ''}</span>
                  </Button>
                )}
              />
            ) : null}
            {canEdit ? (
              <HistoryDialog
                subject="scene"
                id={scene.id}
                trigger={
                  <Button variant="ghost" size="icon-sm" title="Version history">
                    <History />
                    <span className="sr-only">Version history</span>
                  </Button>
                }
                prepare={() => flushRef.current()}
                currentBlocks={() =>
                  sceneBlocks({
                    title: title.trim() || scene.title,
                    summary: scene.summary,
                    body: latestDoc.current,
                  })
                }
                blocksOf={historyBlocks}
                onRestored={onRestored}
              />
            ) : null}
            <Button
              variant="ghost"
              size="icon-sm"
              title="Focus mode"
              onClick={() => setFocusMode(true)}
            >
              <Maximize2 />
              <span className="sr-only">Focus mode</span>
            </Button>
          </div>
        </div>

        {changedElsewhere ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-amber-500/40 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <p className="min-w-0 flex-1">
              This scene was changed somewhere else, for example restored from its history. You have
              text here that is not saved yet, so nothing is saved until you choose.
            </p>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={loadTheirs}>
                Show the other version
              </Button>
              <Button size="sm" onClick={keepMine}>
                Keep my text
              </Button>
            </div>
          </div>
        ) : null}

        <input
          aria-label="Scene title"
          value={title}
          disabled={!canEdit}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          className="w-full bg-transparent font-serif text-3xl font-semibold tracking-tight outline-none"
        />

        <section className="rounded-lg border bg-card">
          <button
            type="button"
            onClick={() => setDetailsOpen((open) => !open)}
            aria-expanded={detailsOpen}
            className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm"
          >
            <span className="font-medium">Scene details</span>
            <span className="truncate text-muted-foreground">
              {[
                scene.povId && names.get(scene.povId)
                  ? `POV: ${names.get(scene.povId)!.name}`
                  : null,
                scene.locationId && names.get(scene.locationId)
                  ? names.get(scene.locationId)!.name
                  : null,
                scene.inWorldDay !== null
                  ? dates.date(scene.inWorldDay)
                  : scene.inWorldDate || null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <ChevronDown
              className={cn(
                'ml-auto size-4 shrink-0 transition-transform',
                detailsOpen && 'rotate-180',
              )}
            />
          </button>
          {detailsOpen ? (
            <div className="grid gap-4 border-t p-4 sm:grid-cols-3">
              <EntityField
                label="Point of view"
                value={scene.povId}
                names={names}
                disabled={!canEdit}
                onChange={(povId) => saveMeta({ povId })}
              />
              <EntityField
                label="Location"
                value={scene.locationId}
                names={names}
                disabled={!canEdit}
                onChange={(locationId) => saveMeta({ locationId })}
              />
              <div className="space-y-1.5 sm:col-span-3">
                <Label>In-world date</Label>
                <DateField
                  label="In-world date"
                  value={scene.inWorldDay}
                  disabled={!canEdit}
                  onChange={(inWorldDay) => saveMeta({ inWorldDay })}
                />
              </div>
              <div className="space-y-1.5 sm:col-span-3">
                <Label htmlFor="scene-date">Time of day or note</Label>
                <Input
                  id="scene-date"
                  defaultValue={scene.inWorldDate}
                  disabled={!canEdit}
                  maxLength={100}
                  placeholder="e.g. the morning after the storm"
                  onBlur={(e) =>
                    e.target.value !== scene.inWorldDate &&
                    saveMeta({ inWorldDate: e.target.value })
                  }
                />
              </div>
              <div className="space-y-1.5 sm:col-span-3">
                <Label htmlFor="scene-summary">Summary</Label>
                <Textarea
                  id="scene-summary"
                  defaultValue={scene.summary}
                  disabled={!canEdit}
                  rows={2}
                  maxLength={2000}
                  placeholder="What happens here, in a line or two."
                  onBlur={(e) =>
                    e.target.value !== scene.summary && saveMeta({ summary: e.target.value })
                  }
                />
              </div>
            </div>
          ) : null}
        </section>

        <section className="rounded-lg border bg-card">
          <button
            type="button"
            onClick={() => setMusicOpen((open) => !open)}
            aria-expanded={musicOpen}
            className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm"
          >
            <span className="font-medium">Soundtrack and handouts</span>
            <span className="truncate text-muted-foreground">
              {scene.soundtrack.length > 0
                ? `${scene.soundtrack.length} ${scene.soundtrack.length === 1 ? 'link' : 'links'}`
                : ''}
            </span>
            <ChevronDown
              className={cn(
                'ml-auto size-4 shrink-0 transition-transform',
                musicOpen && 'rotate-180',
              )}
            />
          </button>
          {musicOpen ? (
            <div className="grid gap-6 border-t p-4 md:grid-cols-2">
              <SceneSoundtrack
                links={scene.soundtrack}
                disabled={!canEdit}
                onSave={(soundtrack) => saveMeta({ soundtrack })}
              />
              <HandoutsPanel tie={{ sceneId: scene.id }} />
            </div>
          ) : null}
        </section>

        {/* Same element in and out of focus mode, so the editor never remounts. */}
        <div
          className={cn(
            focusMode
              ? 'fixed inset-0 z-40 overflow-y-auto bg-background'
              : 'rounded-lg border bg-card focus-within:ring-2 focus-within:ring-ring',
          )}
        >
          {focusMode ? (
            <div className="sticky top-0 z-10 flex items-center gap-3 bg-background/90 px-4 py-2 backdrop-blur">
              <span className="truncate text-sm text-muted-foreground">{title}</span>
              <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                {words.toLocaleString()} words
              </span>
              {canEdit ? <SaveIndicator status={status} /> : null}
              <Button variant="ghost" size="sm" onClick={() => setFocusMode(false)}>
                <Minimize2 /> Exit <kbd className="text-[11px] opacity-60">Esc</kbd>
              </Button>
            </div>
          ) : canEdit ? (
            <Toolbar editor={editor} />
          ) : null}
          <div className={cn(focusMode && 'mx-auto max-w-3xl pb-32')}>
            <MentionHoverLayer index={indexById} onOpen={openInCodex}>
              <EditorContent editor={editor} />
            </MentionHoverLayer>
            {canEdit ? <CommentBubble editor={editor} /> : null}
          </div>
        </div>
        {!focusMode ? (
          <p className="text-xs text-muted-foreground">
            Names from your Codex are underlined as you write. Hover one to preview it;
            Ctrl/Cmd+click opens it beside the scene.
          </p>
        ) : null}
      </div>

      {codexOpen && !focusMode ? (
        <div className="xl:sticky xl:top-6 xl:self-start">
          <CodexPanel
            entityId={codexEntityId}
            onSelect={setCodexEntityId}
            onClose={() => setCodexOpen(false)}
          />
        </div>
      ) : null}
    </div>
  );
}

export { ScenePage as Component };
