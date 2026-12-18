import { Lock } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { errorMessage } from '@/api/client';
import { useSetWikiPageLock, useWikiPageLock } from '@/api/wiki-queries';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/inputs';

/**
 * A password for this one page of the reader wiki, for beta readers. Kept apart from the entry's
 * Save: it takes effect at once, like the wiki's own password. Not a form, because it sits inside
 * the entry's form.
 */
export function WikiPagePassword({ worldId, entityId }: { worldId: string; entityId: string }) {
  const lock = useWikiPageLock(worldId, entityId);
  const set = useSetWikiPageLock(worldId, entityId);
  const [password, setPassword] = useState('');
  const has = lock.data?.hasPassword ?? false;

  async function save(next: string, done: string) {
    try {
      await set.mutateAsync(next);
      setPassword('');
      toast.success(done);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor="wiki-page-password" className="flex items-center gap-1.5">
        <Lock className="size-3.5" /> Password on the reader wiki{' '}
        {lock.data ? (has ? '(one is set)' : '(none)') : null}
      </Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id="wiki-page-password"
          type="text"
          autoComplete="off"
          data-lpignore="true"
          data-1p-ignore
          className="w-full sm:max-w-56"
          value={password}
          maxLength={200}
          onChange={(event) => setPassword(event.target.value)}
          onKeyDown={(event) => {
            // Enter would otherwise save the whole entry.
            if (event.key === 'Enter') {
              event.preventDefault();
              if (password) void save(password, 'Page password set');
            }
          }}
          placeholder={has ? 'A new password' : 'For beta readers'}
        />
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!password || set.isPending}
            onClick={() => save(password, 'Page password set')}
          >
            {has ? 'Change' : 'Set'}
          </Button>
          {has ? (
            <Button
              type="button"
              variant="outline"
              disabled={set.isPending}
              onClick={() => save('', 'Page password removed')}
            >
              Remove
            </Button>
          ) : null}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Wiki readers must enter it to read this page. Its name and type still show in lists, links,
        maps and the timeline; its article, summary, fields and pictures wait. Changing or removing
        it signs out everyone who used the old one. People in your world are not asked.
      </p>
    </div>
  );
}
