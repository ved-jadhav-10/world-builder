import {
  EditorContent,
  useEditor,
  useEditorState,
  type Editor,
  type JSONContent,
} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Placeholder } from '@tiptap/extensions';
import {
  Bold,
  CalendarRange,
  Dices,
  Heading2,
  EyeOff,
  Heading3,
  Italic,
  List,
  Lock,
  Map as MapIcon,
  Variable,
  ListOrdered,
  Quote,
  Redo2,
  Strikethrough,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { RichTextDoc } from '@atlas/shared';
import { useMaps } from '@/api/atlas-queries';
import type { CommentSubject } from '@/api/comment-queries';
import { useTables } from '@/api/table-queries';
import {
  ConditionalBlock,
  MapEmbed,
  SecretBlock,
  SpoilerBlock,
  TableRollEmbed,
  TimelineEmbed,
} from '@/components/rich-text-extensions';
import { CommentBubble } from '@/components/comment-bubble';
import { LivePresence } from '@/components/live-presence';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { NativeSelect } from '@/components/ui/inputs';
import { CommentAnchors } from '@/lib/comment-anchors';
import { useSession } from '@/lib/auth-client';
import { liveExtensions } from '@/lib/live-extensions';
import { canTypeLive } from '@/lib/live-phase';
import type { LiveEditing } from '@/lib/use-live-editing';
import { useCommentAnchors } from '@/lib/use-comment-anchors';
import { useWorld } from '@/lib/world-context';
import { cn } from '@/lib/utils';

function ToolbarButton({
  icon: Icon,
  label,
  active,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        'flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40',
        active && 'bg-accent text-accent-foreground',
      )}
    >
      <Icon className="size-4" />
    </button>
  );
}

/** Extra blocks for lore articles: parts only the GM sees, and maps or timelines shown inline. */
export interface LoreFeatures {
  secret?: boolean;
  /** A block the reader wiki shows only after a chapter (GM only: it needs the manuscript). */
  spoiler?: boolean;
  /** A block shown only while a condition over the world's variables holds (GM only). */
  conditional?: boolean;
  embeds?: boolean;
  /** A rollable table the GM can roll from the article (GM only: players cannot roll). */
  tables?: boolean;
}

function EmbedMenu({ editor }: { editor: Editor }) {
  const { world, types } = useWorld();
  const { data: maps = [] } = useMaps(world.id);
  const [open, setOpen] = useState(false);
  const insert = (content: { type: string; attrs: Record<string, string> }) => {
    editor.chain().focus().insertContent(content).run();
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title="Embed a map or timeline"
          aria-label="Embed a map or timeline"
          onMouseDown={(e) => e.preventDefault()}
          className="flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <MapIcon className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-3">
        <div className="space-y-1.5">
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <MapIcon className="size-4" /> A map
          </p>
          <NativeSelect
            aria-label="Map to embed"
            value=""
            onChange={(event) => {
              if (event.target.value)
                insert({ type: 'mapEmbed', attrs: { mapId: event.target.value } });
            }}
          >
            <option value="">{maps.length ? 'Choose a map…' : 'No maps yet'}</option>
            {maps.map((map) => (
              <option key={map.id} value={map.id}>
                {map.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <CalendarRange className="size-4" /> A timeline
          </p>
          <NativeSelect
            aria-label="Timeline to embed"
            value=""
            onChange={(event) => {
              if (event.target.value !== '') {
                insert({
                  type: 'timelineEmbed',
                  attrs: { typeId: event.target.value === 'all' ? '' : event.target.value },
                });
              }
            }}
          >
            <option value="">Choose what to list…</option>
            <option value="all">Everything dated</option>
            {types.map((type) => (
              <option key={type.id} value={type.id}>
                Only {type.name}
              </option>
            ))}
          </NativeSelect>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Picks one of the world's rollable tables to put in the article as a roller. */
function TableRollMenu({ editor }: { editor: Editor }) {
  const { world } = useWorld();
  const { data: tables = [] } = useTables(world.id);
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title="Add a table to roll"
          aria-label="Add a table to roll"
          onMouseDown={(e) => e.preventDefault()}
          className="flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Dices className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-1.5">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <Dices className="size-4" /> A table to roll
        </p>
        <NativeSelect
          aria-label="Table to roll"
          value=""
          onChange={(event) => {
            if (!event.target.value) return;
            editor
              .chain()
              .focus()
              .insertContent({ type: 'tableRoll', attrs: { tableId: event.target.value } })
              .run();
            setOpen(false);
          }}
        >
          <option value="">{tables.length ? 'Choose a table…' : 'No tables yet'}</option>
          {tables.map((table) => (
            <option key={table.id} value={table.id}>
              {table.name}
            </option>
          ))}
        </NativeSelect>
        <p className="text-xs text-muted-foreground">
          Shows a Roll button in the article. Only you see it, and rolls go in the roll log.
        </p>
      </PopoverContent>
    </Popover>
  );
}

export function Toolbar({ editor, features }: { editor: Editor; features?: LoreFeatures }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      strike: e.isActive('strike'),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      quote: e.isActive('blockquote'),
      secret: e.isActive('secretBlock'),
      spoiler: e.isActive('spoilerBlock'),
      conditional: e.isActive('conditionalBlock'),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const chain = () => editor.chain().focus();

  return (
    <div className="flex flex-wrap items-center gap-0.5 border-b px-2 py-1">
      <ToolbarButton
        icon={Bold}
        label="Bold"
        active={state.bold}
        onClick={() => chain().toggleBold().run()}
      />
      <ToolbarButton
        icon={Italic}
        label="Italic"
        active={state.italic}
        onClick={() => chain().toggleItalic().run()}
      />
      <ToolbarButton
        icon={Strikethrough}
        label="Strikethrough"
        active={state.strike}
        onClick={() => chain().toggleStrike().run()}
      />
      <span className="mx-1 h-4 w-px bg-border" />
      <ToolbarButton
        icon={Heading2}
        label="Heading"
        active={state.h2}
        onClick={() => chain().toggleHeading({ level: 2 }).run()}
      />
      <ToolbarButton
        icon={Heading3}
        label="Subheading"
        active={state.h3}
        onClick={() => chain().toggleHeading({ level: 3 }).run()}
      />
      <ToolbarButton
        icon={List}
        label="Bulleted list"
        active={state.bullet}
        onClick={() => chain().toggleBulletList().run()}
      />
      <ToolbarButton
        icon={ListOrdered}
        label="Numbered list"
        active={state.ordered}
        onClick={() => chain().toggleOrderedList().run()}
      />
      <ToolbarButton
        icon={Quote}
        label="Quote"
        active={state.quote}
        onClick={() => chain().toggleBlockquote().run()}
      />
      {features?.secret ? (
        <ToolbarButton
          icon={Lock}
          label="Secret: only the GM sees this part"
          active={state.secret}
          onClick={() => chain().toggleWrap('secretBlock').run()}
        />
      ) : null}
      {features?.spoiler ? (
        <ToolbarButton
          icon={EyeOff}
          label="Reveal on the wiki only after a chapter"
          active={state.spoiler}
          onClick={() => chain().toggleWrap('spoilerBlock').run()}
        />
      ) : null}
      {features?.conditional ? (
        <ToolbarButton
          icon={Variable}
          label="Show only when: a part that appears only while a condition on the world's variables holds"
          active={state.conditional}
          onClick={() => chain().toggleWrap('conditionalBlock').run()}
        />
      ) : null}
      {features?.embeds ? <EmbedMenu editor={editor} /> : null}
      {features?.tables ? <TableRollMenu editor={editor} /> : null}
      <span className="ml-auto" />
      <ToolbarButton
        icon={Undo2}
        label="Undo"
        disabled={!state.canUndo}
        onClick={() => chain().undo().run()}
      />
      <ToolbarButton
        icon={Redo2}
        label="Redo"
        disabled={!state.canRedo}
        onClick={() => chain().redo().run()}
      />
    </div>
  );
}

/**
 * TipTap editor whose value is ProseMirror JSON (null when empty). With `live` (the article of an
 * entry, edited together with other people) the text lives in the shared document instead: it is
 * not read from `value`, `onChange` is not called, and the server saves it.
 */
export function RichTextEditor({
  value,
  onChange,
  editable = true,
  placeholder = 'Write freely…',
  features,
  commentSubject,
  live,
}: {
  value: RichTextDoc | null;
  onChange: (value: RichTextDoc | null) => void;
  editable?: boolean;
  placeholder?: string;
  features?: LoreFeatures;
  /** Where comments on passages of this text live; leave out where nobody can comment. */
  commentSubject?: CommentSubject;
  live?: LiveEditing;
}) {
  // The shared document is set up a moment after the page shows; the editor is made with it.
  if (live?.active && !live.session) {
    return (
      <div className="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
        Connecting…
      </div>
    );
  }
  return (
    <RichTextEditorBody
      value={value}
      onChange={onChange}
      editable={editable}
      placeholder={placeholder}
      features={features}
      commentSubject={commentSubject}
      live={live}
    />
  );
}

function RichTextEditorBody({
  value,
  onChange,
  editable,
  placeholder,
  features,
  commentSubject,
  live,
}: {
  value: RichTextDoc | null;
  onChange: (value: RichTextDoc | null) => void;
  editable: boolean;
  placeholder: string;
  features?: LoreFeatures;
  commentSubject?: CommentSubject;
  live?: LiveEditing;
}) {
  const { data: auth } = useSession();
  const shared = live?.active ? live.session : null;
  const canType = editable && (!shared || canTypeLive(live!.phase as 'live'));
  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          heading: { levels: [2, 3] },
          link: { openOnClick: false, autolink: true },
          // The shared document keeps each person's own undo history.
          ...(shared ? { undoRedo: false as const } : {}),
        }),
        Placeholder.configure({ placeholder }),
        // The nodes are always known so articles that hold them still open; the buttons that add
        // them only appear where the page asks for them.
        SecretBlock,
        SpoilerBlock,
        ConditionalBlock,
        MapEmbed,
        TimelineEmbed,
        TableRollEmbed,
        ...(commentSubject ? [CommentAnchors] : []),
        ...(shared ? liveExtensions(shared, auth?.user.name ?? 'Someone') : []),
      ],
      content: shared ? undefined : ((value ?? undefined) as JSONContent | undefined),
      editable: canType,
      editorProps: { attributes: { class: 'prose-ink min-h-48 px-4 py-3' } },
      onUpdate: ({ editor: e }) => {
        if (!shared) onChange(e.isEmpty ? null : (e.getJSON() as RichTextDoc));
      },
    },
    [shared],
  );
  useEffect(() => {
    if (!editor.isDestroyed && editor.isEditable !== canType) editor.setEditable(canType);
  }, [editor, canType]);

  useCommentAnchors(editor, commentSubject);

  return (
    <div>
      {live?.wanted && editable ? (
        <div className="mb-1.5 flex justify-end">
          <LivePresence live={live} />
        </div>
      ) : null}
      <div className="rounded-lg border bg-card focus-within:ring-2 focus-within:ring-ring">
        {editable ? <Toolbar editor={editor} features={features} /> : null}
        <EditorContent editor={editor} />
        {commentSubject ? <CommentBubble editor={editor} /> : null}
      </div>
    </div>
  );
}
