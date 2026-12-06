import { MessageSquare, Pencil, Send, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  hasRole,
  MAX_WEBHOOKS_PER_WORLD,
  WEBHOOK_EVENTS,
  WEBHOOK_EVENT_LABELS,
  type WebhookEvent,
  type WorldWebhook,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import {
  useCreateWebhook,
  useDeleteWebhook,
  useTestWebhook,
  useUpdateWebhook,
  useWebhooks,
} from '@/api/webhook-queries';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/inputs';
import { Spinner } from '@/components/ui/misc';
import { timeAgo } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

/** World settings › Discord: channels the world posts to, and what it tells them. */
export function DiscordSettingsCard() {
  const { world, canEdit } = useWorld();
  const webhooks = useWebhooks(world.id, canEdit);
  const create = useCreateWebhook(world.id);
  const [events, setEvents] = useState<WebhookEvent[]>([...WEBHOOK_EVENTS]);
  // Only a GM has anything to set up here; a GM previewing another audience gets the note below.
  if (!hasRole(world.role, 'editor')) return null;

  async function onAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      await create.mutateAsync({
        label: String(data.get('label') ?? ''),
        url: String(data.get('url') ?? ''),
        events,
      });
      form.reset();
      toast.success('Channel added');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  const list = webhooks.data;
  return (
    <section className="space-y-4 rounded-xl border bg-card p-5">
      <div>
        <h2 className="flex items-center gap-2 font-semibold">
          <MessageSquare className="size-4" /> Discord
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Post to a Discord channel where your players are. Only what players can see is ever sent:
          no secret blocks, GM-only fields or hidden entries.
        </p>
      </div>

      {!canEdit ? (
        <p className="text-sm text-muted-foreground">
          Switch back to your own view to change this.
        </p>
      ) : webhooks.isError ? (
        <p className="text-sm text-destructive">{errorMessage(webhooks.error)}</p>
      ) : !list ? (
        <Spinner />
      ) : (
        <>
          {list.length > 0 ? (
            <ul className="space-y-3">
              {list.map((hook) => (
                <WebhookRow key={hook.id} hook={hook} />
              ))}
            </ul>
          ) : null}

          {list.length < MAX_WEBHOOKS_PER_WORLD ? (
            <form onSubmit={onAdd} className="space-y-3 rounded-lg border border-dashed p-4">
              <h3 className="text-sm font-medium">Add a channel</h3>
              <p className="text-xs text-muted-foreground">
                In Discord, open the channel&rsquo;s settings, then Integrations, then Webhooks,
                make a new webhook and copy its address.
              </p>
              <div className="space-y-1.5">
                <Label htmlFor="discord-label">Name</Label>
                <Input
                  id="discord-label"
                  name="label"
                  required
                  maxLength={80}
                  placeholder="Game night"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="discord-url">Webhook address</Label>
                <Input
                  id="discord-url"
                  name="url"
                  required
                  maxLength={300}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="https://discord.com/api/webhooks/…"
                />
              </div>
              <EventChoices value={events} onChange={setEvents} idPrefix="discord-new" />
              <Button type="submit" disabled={create.isPending}>
                Add channel
              </Button>
            </form>
          ) : (
            <p className="text-xs text-muted-foreground">
              A world can post to {MAX_WEBHOOKS_PER_WORLD} channels. Remove one to add another.
            </p>
          )}
        </>
      )}
    </section>
  );
}

function EventChoices({
  value,
  onChange,
  idPrefix,
  disabled,
}: {
  value: WebhookEvent[];
  onChange: (events: WebhookEvent[]) => void;
  idPrefix: string;
  disabled?: boolean;
}) {
  return (
    <fieldset className="space-y-1.5" disabled={disabled}>
      <legend className="text-sm font-medium">Post when</legend>
      {WEBHOOK_EVENTS.map((event) => (
        <label
          key={event}
          htmlFor={`${idPrefix}-${event}`}
          className="flex items-center gap-2 text-sm"
        >
          <input
            id={`${idPrefix}-${event}`}
            type="checkbox"
            className="size-4 accent-primary"
            checked={value.includes(event)}
            onChange={(e) =>
              onChange(
                WEBHOOK_EVENTS.filter((x) => (x === event ? e.target.checked : value.includes(x))),
              )
            }
          />
          {WEBHOOK_EVENT_LABELS[event]}
        </label>
      ))}
    </fieldset>
  );
}

function WebhookRow({ hook }: { hook: WorldWebhook }) {
  const { world } = useWorld();
  const update = useUpdateWebhook(world.id);
  const remove = useDeleteWebhook(world.id);
  const test = useTestWebhook(world.id);
  const [editing, setEditing] = useState(false);

  async function change(input: Parameters<typeof update.mutateAsync>[0]) {
    try {
      await update.mutateAsync(input);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function onTest() {
    try {
      const result = await test.mutateAsync(hook.id);
      if (result.ok) toast.success('Sent. Check your Discord channel.');
      else toast.error(result.error ?? 'Discord did not take the message');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function onSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const url = String(data.get('url') ?? '').trim();
    try {
      await update.mutateAsync({
        id: hook.id,
        label: String(data.get('label') ?? ''),
        ...(url ? { url } : {}),
      });
      setEditing(false);
      toast.success('Saved');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <li className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-40 flex-1">
          <p className="truncate font-medium">{hook.label}</p>
          <code className="block truncate text-xs text-muted-foreground">{hook.maskedUrl}</code>
        </div>
        <Button variant="outline" size="sm" onClick={onTest} disabled={test.isPending}>
          <Send /> Send a test
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setEditing((open) => !open)}>
          <Pencil /> Edit
        </Button>
        <ConfirmDialog
          title={`Remove ${hook.label}?`}
          description="Atlas & Ink stops posting to this channel and forgets its address. The channel itself is not touched."
          confirmLabel="Remove"
          onConfirm={async () => {
            try {
              await remove.mutateAsync(hook.id);
              toast.success('Channel removed');
            } catch (error) {
              toast.error(errorMessage(error));
            }
          }}
          trigger={
            <Button variant="ghost" size="sm" aria-label={`Remove ${hook.label}`}>
              <Trash2 className="text-destructive" />
            </Button>
          }
        />
      </div>

      {editing ? (
        <form onSubmit={onSave} className="space-y-3 rounded-md bg-muted/40 p-3" key={hook.label}>
          <div className="space-y-1.5">
            <Label htmlFor={`label-${hook.id}`}>Name</Label>
            <Input
              id={`label-${hook.id}`}
              name="label"
              defaultValue={hook.label}
              required
              maxLength={80}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`url-${hook.id}`}>New webhook address (leave empty to keep it)</Label>
            <Input
              id={`url-${hook.id}`}
              name="url"
              maxLength={300}
              autoComplete="off"
              spellCheck={false}
              placeholder="https://discord.com/api/webhooks/…"
            />
          </div>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={update.isPending}>
              Save
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={hook.enabled}
          disabled={update.isPending}
          onChange={(event) => change({ id: hook.id, enabled: event.target.checked })}
        />
        Posting is on
      </label>

      <EventChoices
        value={hook.events}
        idPrefix={`events-${hook.id}`}
        disabled={update.isPending}
        onChange={(events) => change({ id: hook.id, events })}
      />

      <p className="text-xs text-muted-foreground">
        {hook.lastSentAt ? (
          hook.lastError ? (
            <span className="text-destructive">
              Last post {timeAgo(hook.lastSentAt)} failed: {hook.lastError}
            </span>
          ) : (
            <>
              Last post {timeAgo(hook.lastSentAt)}: Discord took it
              {hook.lastStatus ? ` (${hook.lastStatus})` : ''}.
            </>
          )
        ) : (
          'Nothing posted yet.'
        )}
      </p>
    </li>
  );
}
