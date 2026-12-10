import { EditorContent, useEditor, type Editor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Placeholder } from '@tiptap/extensions';
import {
  ChevronDown,
  CircleAlert,
  Cloud,
  CloudCheck,
  CloudOff,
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
  richTextBlocks,
  stripSecretBlocks,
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
import { LivePresence } from '@/components/live-presence';
import { KeptCopyAlone, KeptCopyNote } from '@/components/offline-copy-note';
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
import { liveExtensions } from '@/lib/live-extensions';
import { queryGone } from '@/lib/query-gone';
import { SecretBlock } from '@/components/rich-text-extensions';
import { liveLabel } from '@/lib/live-phase';
import { isOfflineFailure } from '@/lib/offline-merge';
import {
  draftAsLeftover,
  dropSceneDraft,
  keepSceneDraft,
  readSceneDraft,
  type SceneDraft,
} from '@/lib/scene-draft';
import { useDebounced } from '@/lib/use-debounced';
import { useLiveEditing, type LiveEditing, type LivePausedInfo } from '@/lib/use-live-editing';
import { useSession } from '@/lib/auth-client';
import { WordHighlight } from '@/lib/word-highlight';
import { useDates } from '@/lib/use-dates';
import { cn } from '@/lib/utils';
import { restStart } from '@/lib/live-rest';
import { bodyKey, remoteChange } from '@/lib/scene-remote';
import { useWorld } from '@/lib/world-context';

const AUTOSAVE_DELAY_MS = 1000;
type SaveStatus = 'saved' | 'pending' | 'saving' | 'error' | 'offline';
/** How often a save that waits for the network is tried again, besides when it comes back. */
const OFFLINE_RETRY_MS = 20_000;

export function ScenePage() {
  const { sceneId = '' } = useParams();
  // Bumped after a version is restored, so the editor starts again from the restored text.
  const [restored, setRestored] = useState(0);
  const { world, canEdit } = useWorld();
  const query = useScene(world.id, sceneId);
  const { data: auth } = useSession();
  const userId = auth?.user.id ?? null;
  // Text kept on this device because a save could not reach the server (undefined while it is
  // looked up). It is picked up here: the page then starts from it, saving the old way, under the
  // same rules as any unsaved text.
  const draftOf = userId ? `${userId}:${sceneId}` : null;
  const [found, setFound] = useState<{ of: string; draft: SceneDraft | null }>();
  const [checkedOf, setCheckedOf] = useState<string | null>(null);
  useEffect(() => {
    if (!userId || !draftOf) return;
    let current = true;
    void readSceneDraft(userId, sceneId).then(
      (draft) => current && setFound({ of: draftOf, draft: draft ?? null }),
    );
    return () => {
      current = false;
    };
  }, [userId, sceneId, draftOf]);
  // undefined while it is looked up.
  const stored = !draftOf ? null : found?.of === draftOf ? found.draft : undefined;
  // Bumped when the chapter this scene is in is restored from the contents.
  const epoch = useRestoreEpoch(world.id);

  // Writers edit the scene together with anyone else who has it open (see use-live-editing.ts).
  // If that cannot be had, or the server ends it, the page goes back to saving by itself, as it
  // always has, with what this tab holds: `rest` is that text and what the server last agreed on.
  // It lasts until the page is reloaded.
  const [rest, setRest] = useState<{ sceneId: string; info: LivePausedInfo | null }>();
  const refetch = query.refetch;
  // Before saving a kept draft the scene is read again, so the draft is weighed against what the
  // server has now and never written over a change made elsewhere. With no network the save waits.
  const mustReread = Boolean(stored) && navigator.onLine;
  const storedChecked = !mustReread || checkedOf === draftOf;
  useEffect(() => {
    if (!mustReread || checkedOf === draftOf) return;
    void refetch().finally(() => setCheckedOf(draftOf));
  }, [mustReread, checkedOf, draftOf, refetch]);
  const storedRest = stored ? { sceneId, info: draftAsLeftover(stored) } : undefined;
  const resting = rest?.sceneId === sceneId ? rest : storedRest;
  const looking = stored === undefined || (stored !== null && !storedChecked);
  const live = useLiveEditing(
    canEdit && !resting && !looking ? `scene:${sceneId}` : null,
    (info) => {
      // Fetch what the server has now first, so the writer's text is weighed against it.
      void refetch().then(() => setRest({ sceneId, info }));
    },
  );

  if (query.isPending || looking) return <PageSpinner />;
  if (queryGone(query) || !query.data) {
    return (
      <div className="space-y-4">
        <EmptyState title="Scene not found">It may have been deleted.</EmptyState>
        <KeptCopyAlone docName={`scene:${sceneId}`} />
      </div>
    );
  }
  // The shared text is being set up, or live editing was just given up and its replacement is.
  if ((live.wanted && !live.session) || (live.phase === 'paused' && !resting)) {
    return <PageSpinner />;
  }
  return (
    <SceneWorkspace
      key={`${query.data.id}:${restored}:${epoch}:${resting ? 'rest' : 'live'}`}
      scene={query.data}
      live={live}
      restDraft={resting?.info ?? null}
      paused={rest?.sceneId === sceneId}
      userId={userId}
      onReread={async () => (await refetch()).data ?? null}
      onRestored={() => {
        // Whatever was held from the live session is replaced by what was just loaded or restored.
        setRest((current) => (current?.sceneId === sceneId ? { sceneId, info: null } : current));
        setRestored((n) => n + 1);
      }}
    />
  );
}

function SaveIndicator({ status }: { status: SaveStatus }) {
  const states: Record<SaveStatus, [ReactNode, string]> = {
    saved: [<CloudCheck key="i" />, 'Saved'],
    offline: [<CloudOff key="i" />, 'Offline: saved on this device'],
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

/** What the header says about saving: the live connection while it is in use, else the save. */
function SavingNote({
  live,
  paused,
  status,
}: {
  live: LiveEditing;
  paused: boolean;
  status: SaveStatus;
}) {
  if (live.active) return <LivePresence live={live} />;
  return (
    <>
      <SaveIndicator status={status} />
      {paused ? (
        <span className="text-xs text-amber-700 dark:text-amber-300">{liveLabel('paused')}</span>
      ) : null}
    </>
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

function SceneWorkspace({
  scene,
  live,
  restDraft,
  paused,
  userId,
  onReread,
  onRestored,
}: {
  scene: Scene;
  live: LiveEditing;
  /** Set when live editing was given up: the text this tab has, and what the server had agreed. */
  restDraft: LivePausedInfo | null;
  /** Live editing was given up on this page, so saving is the old way until it is reloaded. */
  paused: boolean;
  /** Who is writing, for keeping a draft that could not be saved on this device. */
  userId: string | null;
  /** Reads the scene from the server again; null when that failed. */
  onReread: () => Promise<Scene | null>;
  onRestored: () => void;
}) {
  const { world, canEdit, base } = useWorld();
  const { data: auth } = useSession();
  // Bound to the shared document: the text is not loaded from the scene, the server saves it.
  const shared = live.active ? live.session : null;
  // The Word check's breakdown links here with the word to find.
  const focusWord = useSearchParams()[0].get('word');
  const dates = useDates();
  const { tree } = useManuscriptTree();
  const { data: index = [] } = useMentionIndex(world.id);
  const saveBody = useSaveSceneBody(world.id, scene.id);
  const updateNode = useUpdateNode(world.id);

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
  // After live editing is given up, the text this tab has is the one to save (and the server's
  // last text, which it was based on, is what a change elsewhere is weighed against).
  // When the text never arrived (live editing never connected) there is no draft: the empty shared
  // document must not be saved over the scene. A draft the server already has is no conflict.
  const { body: startBody, known: startKnown } = restStart(restDraft, scene.body);
  const latestDoc = useRef<RichTextDoc | null>(startBody);
  const [startsDirty] = useState(() => bodyKey(startBody) !== bodyKey(startKnown));
  const dirty = useRef(startsDirty);
  const [status, setStatus] = useState<SaveStatus>(startsDirty ? 'pending' : 'saved');
  const timer = useRef<number | undefined>(undefined);
  const queue = useRef<Promise<void>>(Promise.resolve());
  // The text this tab loaded or last saved, to tell a change made elsewhere from our own save.
  const known = useRef(bodyKey(startKnown));
  // The same, as text: what a draft kept on the device is based on.
  const knownDoc = useRef<RichTextDoc | null>(startKnown);
  const sending = useRef(0);
  // Texts this tab has replaced with a save that has not finished. The scene may be read again
  // meanwhile and still hold one of them: that is the text our own save is replacing, not a change
  // made elsewhere.
  const superseded = useRef(new Set<string>());
  // The scene was changed elsewhere while this tab had unsaved text: nothing is saved until the
  // writer chooses, so neither version is overwritten without a say.
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  const held = useRef(false);

  // The text could not be sent because there is no network: kept on this device, tried again when
  // the network is back and from time to time, and picked up at the next open.
  const keepOnDevice = (doc: RichTextDoc | null) => {
    dirty.current = true;
    known.current = bodyKey(knownDoc.current);
    setStatus('offline');
    if (userId) {
      void keepSceneDraft(userId, scene.id, {
        body: doc,
        known: knownDoc.current,
        at: Date.now(),
      });
    }
  };

  const flush = useEffectEvent(() => {
    window.clearTimeout(timer.current);
    if (!dirty.current || held.current) return queue.current;
    const doc = latestDoc.current;
    // A request made now would only wait for the network; keep the text instead.
    if (!navigator.onLine) {
      keepOnDevice(doc);
      return queue.current;
    }
    dirty.current = false;
    setStatus('saving');
    sending.current += 1;
    const next = bodyKey(doc);
    if (next !== known.current) superseded.current.add(known.current);
    known.current = next;
    queue.current = queue.current.then(async () => {
      try {
        await saveBody.mutateAsync(doc, {
          onSuccess: (saved) => {
            known.current = bodyKey(saved.body);
            knownDoc.current = saved.body;
          },
        });
        sending.current -= 1;
        if (sending.current === 0) superseded.current.clear();
        if (userId && !dirty.current) void dropSceneDraft(userId, scene.id);
        setStatus(dirty.current ? 'pending' : 'saved');
      } catch (error) {
        sending.current -= 1;
        if (sending.current === 0) superseded.current.clear();
        if (isOfflineFailure(error, navigator.onLine)) return keepOnDevice(doc);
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
    // The GM-only notes block is not part of the story, as on the server.
    setWords(countWords(richTextBlocks(stripSecretBlocks(latestDoc.current)).join('\n')));
    // With the shared document the server saves; only the word count and the text (for the
    // history comparison) are kept up to date here.
    if (shared) return;
    dirty.current = true;
    setStatus('pending');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), AUTOSAVE_DELAY_MS);
  });

  const canTypeNow = canEdit && (!shared || live.typable);
  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          heading: { levels: [2, 3] },
          link: { openOnClick: false, autolink: true },
          // The shared document keeps each person's own undo history.
          ...(shared ? { undoRedo: false as const } : {}),
        }),
        Placeholder.configure({ placeholder: 'Begin the scene…' }),
        // Notes brought in from Scrivener sit in a GM-only block; without it the editor would drop them.
        SecretBlock,
        MentionHighlight,
        CommentAnchors,
        WordHighlight,
        ...(shared ? liveExtensions(shared, auth?.user.name ?? 'Someone') : []),
      ],
      // The shared text arrives from the server; otherwise the scene (or, after live editing was
      // given up, what this tab had) is loaded.
      content: shared ? undefined : ((startBody ?? undefined) as JSONContent | undefined),
      editable: canTypeNow,
      editorProps: {
        attributes: { class: 'prose-ink prose-manuscript min-h-[55vh] px-6 py-8 sm:px-12' },
      },
    },
    [shared],
  );
  useEffect(() => {
    if (!editor.isDestroyed && editor.isEditable !== canTypeNow) editor.setEditable(canTypeNow);
  }, [editor, canTypeNow]);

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
    // With the shared document, a change made elsewhere arrives in the editor itself.
    if (shared) return;
    const change = remoteChange(
      known.current,
      scene.body,
      dirty.current || sending.current > 0,
      sending.current > 0 ? superseded.current : undefined,
    );
    if (change === 'reload') onRestored();
    else if (change === 'ask') {
      held.current = true;
      setChangedElsewhere(true);
    }
  });
  useEffect(() => checkRemote(), [scene.body]);
  // Text carried over from live editing is saved the usual way, unless the scene was changed
  // elsewhere meanwhile (then the writer is asked first, as above).
  useEffect(() => {
    if (dirty.current) timer.current = window.setTimeout(() => void flush(), 0);
  }, []);

  // Waiting for the network: when it is back (and now and then, in case the browser misses it),
  // the scene is read again first, so text kept offline is never saved over a change made
  // elsewhere, and then saved.
  const retryOffline = useEffectEvent(async () => {
    if (status !== 'offline' || held.current || !navigator.onLine) return;
    const fresh = await onReread();
    if (!fresh || held.current) return;
    const change = remoteChange(known.current, fresh.body, true);
    if (change === 'ask') {
      held.current = true;
      setChangedElsewhere(true);
      return;
    }
    void flush();
  });
  useEffect(() => {
    const retry = () => void retryOffline();
    window.addEventListener('online', retry);
    const interval = window.setInterval(retry, OFFLINE_RETRY_MS);
    return () => {
      window.removeEventListener('online', retry);
      window.clearInterval(interval);
    };
  }, []);

  /** Drops the unsaved text here and shows the other version. */
  const loadTheirs = () => {
    window.clearTimeout(timer.current);
    dirty.current = false;
    held.current = false;
    if (userId) void dropSceneDraft(userId, scene.id);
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
  // Text not saved yet: typed here and waiting for its turn, or not yet sent to the server.
  const hasUnsavedText = useEffectEvent(
    () => dirty.current || Boolean(shared?.provider.hasUnsyncedChanges),
  );
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => onKeyDown(e);
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (hasUnsavedText()) e.preventDefault();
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
            {canEdit ? <SavingNote live={live} paused={paused} status={status} /> : null}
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
                prepare={() => (shared ? live.saveNow() : flushRef.current())}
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

        <KeptCopyNote docName={`scene:${scene.id}`} live={live} />

        {changedElsewhere ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-amber-500/40 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <p className="min-w-[14rem] flex-1">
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
              {canEdit ? <SavingNote live={live} paused={paused} status={status} /> : null}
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
