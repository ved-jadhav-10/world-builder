import { PenLine, Plus, Shuffle, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  MAX_PROMPT_LENGTH,
  PROMPT_TOPICS,
  PROMPT_TOPIC_LABELS,
  promptsOnTopic,
  shufflePrompts,
  WRITING_PROMPTS,
  type PromptTopic,
  type WritingPrompt,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useAddPrompt, useDeletePrompt, useIsAdmin, usePrompts } from '@/api/challenge-queries';
import { AnswerInWorldDialog, PromptOfTheDay, PublicHeader } from '@/components/challenge-parts';
import { Button } from '@/components/ui/button';
import { Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import { Badge } from '@/components/ui/misc';
import { useSession } from '@/lib/auth-client';
import { cn } from '@/lib/utils';

/**
 * Writing prompts: the built-in list (read-only) and any a site administrator added, filtered by
 * topic and shuffled on request. "Answer in a world" starts an entry with the prompt in its
 * summary. Open to everyone; answering needs an account.
 */
export function Component() {
  const session = useSession();
  const prompts = usePrompts();
  const isAdmin = useIsAdmin(Boolean(session.data));
  const [topic, setTopic] = useState<PromptTopic | null>(null);
  // A shuffle is a new order; before the first one the list is in its fixed order.
  const [order, setOrder] = useState<number | null>(null);

  useEffect(() => {
    document.title = 'Writing prompts · Atlas & Ink';
    return () => {
      document.title = 'Atlas & Ink';
    };
  }, []);

  const all: WritingPrompt[] = useMemo(
    () => [...WRITING_PROMPTS, ...(prompts.data?.custom ?? [])],
    [prompts.data?.custom],
  );
  const shown = useMemo(() => {
    const filtered = promptsOnTopic(all, topic);
    if (order === null) return filtered;
    // The shuffle is seeded by a counter, so the same click order gives the same list on a rerender.
    let state = (order * 2654435761) >>> 0;
    const random = () => {
      state = (Math.imul(state ^ (state >>> 15), 2246822507) + 0x9e3779b9) >>> 0;
      return state / 4294967296;
    };
    return shufflePrompts(filtered, random);
  }, [all, topic, order]);

  return (
    <div className="min-h-dvh">
      <PublicHeader here="prompts" />
      <main className="mx-auto max-w-5xl px-4 pb-16 pt-8">
        <h1 className="font-serif text-5xl font-medium">Writing prompts</h1>
        <p className="mt-2 max-w-xl text-muted-foreground">
          Short questions for when the page is blank. Pick one, and answer it as a new entry in any
          of your worlds.
        </p>

        <PromptOfTheDay className="mt-6" />

        <div className="mt-8 flex flex-wrap items-center gap-2" role="group" aria-label="Topic">
          {[null, ...PROMPT_TOPICS].map((value) => (
            <button
              key={value ?? 'all'}
              type="button"
              aria-pressed={topic === value}
              onClick={() => setTopic(value)}
              className={cn(
                'min-h-9 rounded-full border px-3 text-sm transition-colors',
                topic === value ? 'border-foreground bg-muted font-medium' : 'hover:bg-muted/60',
              )}
            >
              {value ? PROMPT_TOPIC_LABELS[value] : 'All topics'}
            </button>
          ))}
          <Button
            variant="outline"
            size="sm"
            className="ml-auto"
            onClick={() => setOrder((current) => (current ?? 0) + 1)}
          >
            <Shuffle /> Shuffle
          </Button>
        </div>

        <ul className="mt-6 grid gap-3 sm:grid-cols-2" aria-label="Prompts">
          {shown.map((prompt) => (
            <li key={prompt.id} className="flex flex-col rounded-xl border bg-card p-4">
              <p className="flex-1 text-[15px] leading-relaxed">{prompt.text}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Badge>{PROMPT_TOPIC_LABELS[prompt.topic]}</Badge>
                {!prompt.builtIn ? <Badge>Added by the site</Badge> : null}
                <span className="ml-auto flex items-center gap-1">
                  {isAdmin && !prompt.builtIn ? <RemovePrompt prompt={prompt} /> : null}
                  <AnswerInWorldDialog
                    prompt={prompt}
                    trigger={
                      <Button variant="outline" size="sm">
                        <PenLine /> Answer in a world
                      </Button>
                    }
                  />
                </span>
              </div>
            </li>
          ))}
        </ul>
        {shown.length === 0 ? (
          <p className="mt-6 text-muted-foreground">No prompts on that topic yet.</p>
        ) : null}

        {isAdmin ? <AddPromptForm /> : null}
      </main>
    </div>
  );
}

function RemovePrompt({ prompt }: { prompt: WritingPrompt }) {
  const remove = useDeletePrompt();
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label="Remove this prompt"
      disabled={remove.isPending}
      onClick={() =>
        remove.mutate(prompt.id, {
          onSuccess: () => toast.success('Prompt removed'),
          onError: (error) => toast.error(errorMessage(error)),
        })
      }
    >
      <Trash2 />
    </Button>
  );
}

/** Site administrators only: add a prompt of your own. The built-in ones cannot be changed. */
function AddPromptForm() {
  const add = useAddPrompt();
  const [topic, setTopic] = useState<PromptTopic>('places');
  const [text, setText] = useState('');

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    try {
      await add.mutateAsync({ topic, text });
      setText('');
      toast.success('Prompt added');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-10 space-y-3 rounded-xl border bg-card p-5">
      <h2 className="font-serif text-xl font-medium">Add a prompt</h2>
      <p className="text-sm text-muted-foreground">
        Only site administrators see this. It joins the list for everyone; the built-in prompts and
        the prompt of the day are not changed.
      </p>
      <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
        <div className="space-y-1.5">
          <Label htmlFor="new-prompt-topic">Topic</Label>
          <NativeSelect
            id="new-prompt-topic"
            value={topic}
            onChange={(event) => setTopic(event.target.value as PromptTopic)}
          >
            {PROMPT_TOPICS.map((value) => (
              <option key={value} value={value}>
                {PROMPT_TOPIC_LABELS[value]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="new-prompt-text">Prompt</Label>
          <Textarea
            id="new-prompt-text"
            value={text}
            maxLength={MAX_PROMPT_LENGTH}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
      </div>
      <Button type="submit" disabled={add.isPending || text.trim().length < 8}>
        <Plus /> Add prompt
      </Button>
    </form>
  );
}
