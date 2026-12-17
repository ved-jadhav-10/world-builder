import { Dices } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import type { RollLogEntry, TableQuestion } from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useFetchQuestions, useRollTable } from '@/api/table-queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Input, Label, NativeSelect } from '@/components/ui/inputs';
import { answersToSend, questionsAnswered, rollerKind } from '@/lib/roll-helpers';
import { useWorld } from '@/lib/world-context';

interface Pending {
  tableId: string;
  visibility: 'gm' | 'player';
  /** A GM's try: the result is shown but not logged, announced or posted. */
  test?: boolean;
  questions: TableQuestion[];
  onRolled: (entry: RollLogEntry) => void;
}

/**
 * Rolls a table the way every roller does: if the table asks questions (`{{ask: …}}`), it asks
 * them first in a small dialog, then rolls with the answers. Put `dialog` anywhere in the page.
 */
export function useAskingRoll(worldId: string): {
  roll: (args: Omit<Pending, 'questions'>) => void;
  isPending: boolean;
  dialog: ReactNode;
} {
  // A player rolls through their own route, which reads only what they can see.
  const { world, audience, previewing, canEdit } = useWorld();
  const asPlayer = rollerKind({ role: world.role, audience, previewing, canEdit }) === 'player';
  const rollTable = useRollTable(worldId, asPlayer);
  const fetchQuestions = useFetchQuestions(worldId);
  const [checking, setChecking] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});

  const go = (args: Omit<Pending, 'questions'>, answers: Record<string, string>) =>
    rollTable.mutate(
      { tableId: args.tableId, visibility: args.visibility, answers, test: args.test },
      {
        onSuccess: (entry) => {
          setPending(null);
          args.onRolled(entry);
        },
        onError: (error) => toast.error(errorMessage(error)),
      },
    );

  const roll = (args: Omit<Pending, 'questions'>) => {
    setChecking(true);
    fetchQuestions(args.tableId)
      .then((questions) => {
        if (questions.length === 0) {
          go(args, {});
          return;
        }
        setDraft({});
        setPending({ ...args, questions });
      })
      .catch((error) => toast.error(errorMessage(error)))
      .finally(() => setChecking(false));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (pending) go(pending, answersToSend(draft));
  };

  const dialog = (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => !open && setPending(null)}
      modal={false}
    >
      <DialogContent
        ownBackdrop
        title="Before rolling"
        description="This table asks a few things. Leave a choice on “Pick at random” to let the dice decide."
      >
        <form onSubmit={submit} className="space-y-4">
          {pending?.questions.map((question, index) => (
            <div key={question.name} className="space-y-1.5">
              <Label htmlFor={`ask-${index}`}>{question.name}</Label>
              {question.choices && question.choices.length > 0 ? (
                <NativeSelect
                  id={`ask-${index}`}
                  value={draft[question.name] ?? ''}
                  onChange={(event) => setDraft({ ...draft, [question.name]: event.target.value })}
                >
                  <option value="">Pick at random</option>
                  {question.choices.map((choice) => (
                    <option key={choice} value={choice}>
                      {choice}
                    </option>
                  ))}
                </NativeSelect>
              ) : (
                <Input
                  id={`ask-${index}`}
                  autoFocus={index === 0}
                  value={draft[question.name] ?? ''}
                  maxLength={200}
                  onChange={(event) => setDraft({ ...draft, [question.name]: event.target.value })}
                />
              )}
            </div>
          ))}
          <DialogFooter className="mt-0">
            <Button variant="outline" onClick={() => setPending(null)}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                rollTable.isPending || !pending || !questionsAnswered(pending.questions, draft)
              }
            >
              <Dices /> Roll
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );

  return { roll, isPending: rollTable.isPending || checking, dialog };
}
