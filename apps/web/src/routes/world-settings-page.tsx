import { BookOpen, CalendarDays, Coins, Download, FileText, Users, Variable } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { errorMessage } from '@/api/client';
import type { World } from '@atlas/shared';
import {
  downloadExport,
  downloadFoundryExport,
  downloadGameDevExport,
  downloadMarkdownExport,
  downloadStoryBible,
  type ExportAudience,
  useDeleteWorld,
  useUpdateWorld,
} from '@/api/queries';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { DiscordSettingsCard } from '@/components/discord-settings-card';
import { ImportHomebreweryCard } from '@/components/import-homebrewery-card';
import { ImportNotesCard } from '@/components/import-notes-card';
import { SystemPackCard } from '@/components/system-pack-card';
import { ImportScrivenerCard } from '@/components/import-scrivener-card';
import { ManuscriptExportDialog } from '@/components/manuscript-export-dialog';
import { Button } from '@/components/ui/button';
import { WikiReadersCard } from '@/components/wiki-readers-card';
import { WikiSettingsCard } from '@/components/wiki-settings-card';
import { Input, Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import { useWorld } from '@/lib/world-context';

export function WorldSettingsPage() {
  const { world, base, canEdit } = useWorld();
  const isOwner = world.role === 'owner';
  const updateWorld = useUpdateWorld(world);
  const deleteWorld = useDeleteWorld(world.id);
  const navigate = useNavigate();
  const [exporting, setExporting] = useState(false);
  const [audience, setAudience] = useState<ExportAudience>('gm');

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await updateWorld.mutateAsync({
        name: String(form.get('name')),
        description: String(form.get('description')),
      });
      toast.success('World updated');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function onExport(download: (world: World, audience: ExportAudience) => Promise<void>) {
    setExporting(true);
    try {
      await download(world, audience);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="max-w-2xl space-y-10">
      <h1 className="font-serif text-2xl font-semibold">World settings</h1>

      <form onSubmit={onSubmit} className="space-y-4" key={world.updatedAt}>
        <div className="space-y-1.5">
          <Label htmlFor="world-name">Name</Label>
          <Input
            id="world-name"
            name="name"
            defaultValue={world.name}
            required
            maxLength={120}
            disabled={!isOwner}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="world-description">Description</Label>
          <Textarea
            id="world-description"
            name="description"
            defaultValue={world.description}
            maxLength={2000}
            disabled={!isOwner}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          The address stays <code>/w/{world.slug}</code> even if you rename the world.
        </p>
        {isOwner ? (
          <Button type="submit" disabled={updateWorld.isPending}>
            Save
          </Button>
        ) : null}
      </form>

      {isOwner ? (
        <section className="space-y-3 rounded-xl border bg-card p-5">
          <h2 className="font-semibold">People</h2>
          <p className="text-sm text-muted-foreground">
            Invite players, readers and co-GMs with a link, and change who can see what.
          </p>
          <Button asChild variant="outline">
            <Link to={`${base}/settings/people`}>
              <Users /> Manage people
            </Link>
          </Button>
        </section>
      ) : null}

      <section className="space-y-3 rounded-xl border bg-card p-5">
        <h2 className="font-semibold">Calendar</h2>
        <p className="text-sm text-muted-foreground">
          Months, weekdays, leap years, eras and moons: how dates work in {world.name}.
        </p>
        <Button asChild variant="outline">
          <Link to={`${base}/settings/calendar`}>
            <CalendarDays /> Edit the calendar
          </Link>
        </Button>
      </section>

      {canEdit ? (
        <section className="space-y-3 rounded-xl border bg-card p-5">
          <h2 className="font-semibold">Currencies</h2>
          <p className="text-sm text-muted-foreground">
            Coins and how they compare, so a price can be shown in another currency.
          </p>
          <Button asChild variant="outline">
            <Link to={`${base}/settings/currencies`}>
              <Coins /> Edit the currencies
            </Link>
          </Button>
        </section>
      ) : null}

      {canEdit ? (
        <section className="space-y-3 rounded-xl border bg-card p-5">
          <h2 className="font-semibold">Variables</h2>
          <p className="text-sm text-muted-foreground">
            Flags and numbers like <code>war_started</code>, so a part of an article can show only
            when its condition holds. Only you see them.
          </p>
          <Button asChild variant="outline">
            <Link to={`${base}/settings/variables`}>
              <Variable /> Manage variables
            </Link>
          </Button>
        </section>
      ) : null}

      <SystemPackCard />

      <WikiSettingsCard />

      <WikiReadersCard />

      <DiscordSettingsCard />

      <ImportNotesCard />

      <ImportScrivenerCard />

      <ImportHomebreweryCard />

      <section className="space-y-3 rounded-xl border bg-card p-5">
        <h2 className="font-semibold">Export</h2>
        <p className="text-sm text-muted-foreground">
          Download everything in this world (entries, types, relationships, tags, the manuscript,
          maps, calendar and timeline) as one JSON file. Your work is always yours to take with you.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor="export-audience">Export for</Label>
          <NativeSelect
            id="export-audience"
            className="h-9 w-auto"
            value={audience}
            onChange={(event) => setAudience(event.target.value as ExportAudience)}
          >
            <option value="gm">Me (everything)</option>
            <option value="player">Players</option>
            <option value="reader">Readers</option>
            <option value="public">The public</option>
          </NativeSelect>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => onExport(downloadExport)} disabled={exporting}>
            <Download /> Download JSON
          </Button>
          <Button
            variant="outline"
            onClick={() => onExport(downloadMarkdownExport)}
            disabled={exporting}
          >
            <FileText /> Download Markdown (zip)
          </Button>
          <Button
            variant="outline"
            onClick={() => onExport(downloadStoryBible)}
            disabled={exporting}
          >
            <FileText /> Story bible (PDF)
          </Button>
          {canEdit ? (
            <Button asChild variant="outline">
              <Link to={`${base}/settings/book`}>
                <BookOpen /> Publish as a book
              </Link>
            </Button>
          ) : null}
          <Button
            variant="outline"
            onClick={() => onExport(downloadFoundryExport)}
            disabled={exporting}
          >
            <Download /> Foundry VTT module (zip)
          </Button>
          <Button
            variant="outline"
            onClick={() => onExport(downloadGameDevExport)}
            disabled={exporting}
          >
            <Download /> Game engines (zip)
          </Button>
          <ManuscriptExportDialog
            trigger={
              <Button variant="outline">
                <FileText /> Manuscript (Word, PDF, e-book)
              </Button>
            }
          />
        </div>
        <p className="text-xs text-muted-foreground">
          The Markdown zip is one note per entry with links between them, ready to open in Obsidian,
          plus your pictures and the JSON. By default these include GM-only content; pick Players,
          Readers or The public to get a copy with only what they can see (no secret blocks, no
          manuscript, no GM notes). The story bible follows the same choice. The manuscript exports
          are always your own scenes; use "Leave out secret blocks and notes" in their dialog for a
          beta-reader copy.
        </p>
        <p className="text-xs text-muted-foreground">
          The Foundry VTT module brings your entries and handouts in as journal entries, your maps
          as scenes with their pins as map notes, and your rollable tables as Foundry tables.
          Entries with a stat block (D&D 5th edition) also come in as NPC actors for the dnd5e
          system, in an Actors pack, and an Encounter entry gets an encounter page in the GM copy.
          GM-only stat blocks and encounters never go into the Players, Readers or public copies.
          Unzip it into Foundry's modules folder and switch it on in your world; the readme inside
          says how. Pick Players for a copy you can give to your table.
        </p>
        <p className="text-xs text-muted-foreground">
          The game engines zip has one JSON file for each kind of entry (with a schema), your links
          and calendar, and small helpers for Unity, Godot and Unreal; the readme inside says how to
          use them. Pick Players for a copy you can ship with a game.
        </p>
      </section>

      {isOwner ? (
        <section className="space-y-3 rounded-xl border border-destructive/40 p-5">
          <h2 className="font-semibold text-destructive">Delete world</h2>
          <p className="text-sm text-muted-foreground">
            Removes {world.name} and everything in it from your worlds. Export it first if you might
            want it back.
          </p>
          <ConfirmDialog
            title={`Delete ${world.name}?`}
            description="The world and all of its entries will no longer be accessible."
            confirmLabel="Delete world"
            onConfirm={async () => {
              try {
                await deleteWorld.mutateAsync();
                toast.success(`${world.name} deleted`);
                void navigate('/');
              } catch (error) {
                toast.error(errorMessage(error));
              }
            }}
            trigger={<Button variant="destructive">Delete world</Button>}
          />
        </section>
      ) : null}
    </div>
  );
}
