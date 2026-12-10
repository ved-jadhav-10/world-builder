import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { MAX_JOURNAL_LENGTH } from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useJournal, usePlayerJournals, useSaveJournal } from '@/api/journal-queries';
import { Textarea } from '@/components/ui/inputs';
import { Spinner } from '@/components/ui/misc';
import { journalToSave } from '@/lib/journal-save';
import { useWorld } from '@/lib/world-context';

/** The signed-in person's own notes on this entry. Autosaves a moment after typing stops. */
function MyNotes({ entityId }: { entityId: string }) {
  const { world } = useWorld();
  const { data, isPending, error } = useJournal(world.id, entityId, true);
  const save = useSaveJournal(world.id, entityId);
  const [text, setText] = useState('');
  const loaded = useRef(false);
  // Null after a failed save, so the next change (or unmount) sends the text again.
  const saved = useRef<string | null>('');
  // What is in the box. Set only by loading and by typing, so it is never a stale blank.
  const latest = useRef('');

  useEffect(() => {
    if (data && !loaded.current) {
      loaded.current = true;
      saved.current = data.body;
      latest.current = data.body;
      setText(data.body);
    }
  }, [data]);

  const flush = useEffectEvent(() => {
    const sent = journalToSave(loaded.current, latest.current, saved.current);
    if (sent === null) return;
    saved.current = sent;
    save.mutate(sent, { onError: () => (saved.current = null) });
  });

  // Save a moment after typing stops, and once more when the box goes away with text waiting. Each
  // change restarts the timer, and what is sent comes from `latest`, so nothing is sent before
  // the note has loaded and a quick clear right after opening is saved like any other change.
  const [edits, setEdits] = useState(0);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (edits === 0) return;
    const timer = setTimeout(() => {
      setWaiting(false);
      flush();
    }, 800);
    return () => clearTimeout(timer);
  }, [edits]);
  useEffect(() => () => flush(), []);

  if (isPending) return <Spinner />;
  if (error) return <p className="text-sm text-destructive">{errorMessage(error)}</p>;
  const status = save.isError
    ? 'Not saved'
    : waiting || save.isPending
      ? 'Saving…'
      : save.isSuccess || data?.updatedAt
        ? 'Saved'
        : '';
  return (
    <div className="space-y-1.5">
      <Textarea
        aria-label="My notes on this entry"
        value={text}
        maxLength={MAX_JOURNAL_LENGTH}
        rows={4}
        onChange={(event) => {
          latest.current = event.target.value;
          setText(event.target.value);
          setWaiting(true);
          setEdits((count) => count + 1);
        }}
        placeholder="What your character knows or suspects about this. Only you and the GM can read it."
      />
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {status}
      </p>
    </div>
  );
}

function PlayersNotes({ entityId }: { entityId: string }) {
  const { world } = useWorld();
  const { data } = usePlayerJournals(world.id, entityId, true);
  const others = data ?? [];
  if (others.length === 0) return null;
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">Players' notes</h3>
      <ul className="space-y-2">
        {others.map((note) => (
          <li key={note.author.id} className="rounded-lg border bg-card p-3 text-sm">
            <p className="font-medium">{note.author.name}</p>
            <p className="whitespace-pre-wrap text-muted-foreground">{note.body}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Private notes on an entry. Players write their own; the GM reads everyone's. Not shown to
 * readers, or while previewing as someone else.
 */
export function JournalPanel({ entityId }: { entityId: string }) {
  const { world, previewing, audience } = useWorld();
  const mayWrite = ['owner', 'editor', 'commenter', 'player'].includes(world.role);
  if (!mayWrite || previewing) return null;
  return (
    <section className="space-y-3" aria-label="Notes of my own">
      <h2 className="text-sm font-semibold">My notes</h2>
      <MyNotes entityId={entityId} />
      {audience === 'gm' ? <PlayersNotes entityId={entityId} /> : null}
    </section>
  );
}
