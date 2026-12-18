import {
  Dices,
  FileImage,
  MessagesSquare,
  NotebookPen,
  Swords,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { useEffect } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { useBoardUnread } from '@/api/party-board-queries';
import { useWorlds } from '@/api/queries';
import {
  CharacterTab,
  DiceTab,
  FightTab,
  HandoutsTab,
  NotesTab,
} from '@/components/companion-parts';
import { OfflineIndicator } from '@/components/offline-watcher';
import { NextSessionCard } from '@/components/schedule-parts';
import { BoardListView, ThreadView } from '@/components/party-board-views';
import { EmptyState, PageSpinner } from '@/components/ui/misc';
import { useSession } from '@/lib/auth-client';
import { companionPath, readLastCompanionWorld, writeLastCompanionWorld } from '@/lib/companion';
import { worldManifest } from '@/lib/companion-manifest';
import { useRaiseToasts } from '@/lib/toast-offset';
import { useCompanionFight, useCompanionHandouts } from '@/lib/use-companion';
import { cn } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

/*
 * "At the table": the world on a phone, for someone playing (or a GM with a phone in hand). One
 * page inside the app, with six big tabs: character, handouts, dice, the fight, the party board
 * and notes. It
 * shows only what the person's own audience is sent, from the same endpoints as the rest of the
 * app. It can be installed to the home screen (see public/manifest.webmanifest); while it is open
 * it swaps in a manifest for this world, so the installed icon starts here.
 */

const TABS = ['character', 'handouts', 'dice', 'fight', 'board', 'notes'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABELS: Record<Tab, { label: string; icon: LucideIcon }> = {
  character: { label: 'Character', icon: UserRound },
  handouts: { label: 'Handouts', icon: FileImage },
  dice: { label: 'Dice', icon: Dices },
  fight: { label: 'Fight', icon: Swords },
  board: { label: 'Board', icon: MessagesSquare },
  notes: { label: 'Notes', icon: NotebookPen },
};
const isTab = (value: string | null): value is Tab => TABS.includes(value as Tab);

/** The party board inside the phone frame: the thread list, or one thread (`?thread=`). */
function BoardTab() {
  const { base } = useWorld();
  const [params] = useSearchParams();
  const thread = params.get('thread');
  const home = `${companionPath(base)}?tab=board`;
  return thread ? (
    <ThreadView threadId={thread} backHref={home} big />
  ) : (
    <BoardListView
      hrefFor={(id, post) => `${home}&thread=${id}${post ? `&post=${post}` : ''}`}
      big
    />
  );
}

/** Points the page's manifest at this world while it is open, and puts the old one back after. */
function useWorldManifest(world: { name: string; slug: string }) {
  const { name, slug } = world;
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!link) return;
    const original = link.getAttribute('href');
    let url: string | null = null;
    try {
      const manifest = worldManifest(window.location.origin, { name, slug });
      url = URL.createObjectURL(
        new Blob([JSON.stringify(manifest)], { type: 'application/manifest+json' }),
      );
      link.setAttribute('href', url);
    } catch {
      // The static manifest stays; installing still works, and starts at the world picker.
    }
    return () => {
      if (original) link.setAttribute('href', original);
      if (url) URL.revokeObjectURL(url);
    };
  }, [name, slug]);
}

export function CompanionPage() {
  const { world, base, audience } = useWorld();
  const { data: session } = useSession();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab: Tab = isTab(requested) ? requested : 'character';
  const handouts = useCompanionHandouts();
  const fight = useCompanionFight();
  const board = useBoardUnread(world.id, true);
  useWorldManifest(world);
  useRaiseToasts();

  const userId = session?.user.id;
  useEffect(() => {
    if (userId) writeLastCompanionWorld(userId, world.slug);
  }, [userId, world.slug]);

  // Readers and commenters have no part in the game: no dice, handouts or fight to show.
  if (audience !== 'player' && audience !== 'gm') {
    return (
      <div className="mx-auto max-w-md px-4 py-16">
        <EmptyState title="At the table is for players and the GM">
          Readers can browse the world from the full app.
          <Link to={base} className="mt-4 block text-primary underline">
            Open {world.name}
          </Link>
        </EmptyState>
      </div>
    );
  }

  const badges: Partial<Record<Tab, number>> = {
    handouts: handouts.newCount,
    fight: fight.data ? 1 : 0,
    board: board.data?.posts ?? 0,
  };

  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col">
      <header className="sticky top-0 z-30 flex items-center gap-2 border-b bg-background/95 px-4 py-3 backdrop-blur">
        <h1 className="min-w-0 flex-1 truncate font-serif text-lg font-semibold">{world.name}</h1>
        <OfflineIndicator />
        <Link
          to={base}
          className="inline-flex min-h-14 items-center px-2 text-sm text-muted-foreground underline"
        >
          Full app
        </Link>
      </header>
      <main className="flex-1 px-4 pb-28 pt-4">
        <div className="mb-4 empty:hidden">
          <NextSessionCard big />
        </div>
        {tab === 'character' ? <CharacterTab /> : null}
        {tab === 'handouts' ? <HandoutsTab data={handouts} /> : null}
        {tab === 'dice' ? <DiceTab /> : null}
        {tab === 'fight' ? <FightTab query={fight} /> : null}
        {tab === 'board' ? <BoardTab /> : null}
        {tab === 'notes' ? <NotesTab /> : null}
      </main>
      <nav
        aria-label="At the table"
        className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur"
      >
        <ul className="mx-auto grid max-w-xl grid-cols-6">
          {TABS.map((id) => {
            const { label, icon: Icon } = TAB_LABELS[id];
            const count = badges[id] ?? 0;
            return (
              <li key={id}>
                <button
                  type="button"
                  aria-current={tab === id ? 'page' : undefined}
                  onClick={() =>
                    setParams(
                      (current) => {
                        const next = new URLSearchParams(current);
                        next.set('tab', id);
                        // Each tab starts at its own beginning, not inside a thread.
                        next.delete('thread');
                        next.delete('post');
                        return next;
                      },
                      { replace: true },
                    )
                  }
                  className={cn(
                    'relative flex min-h-16 w-full flex-col items-center justify-center gap-1 text-xs',
                    tab === id ? 'font-semibold text-primary' : 'text-muted-foreground',
                  )}
                >
                  <Icon className="size-6" />
                  {label}
                  {count > 0 ? (
                    <span
                      role="img"
                      aria-label={id === 'fight' ? 'A fight is on' : `${count} new`}
                      className={cn(
                        'absolute right-[22%] top-2 rounded-full bg-primary text-[11px] font-medium leading-4 text-primary-foreground',
                        id === 'fight' ? 'size-2.5' : 'min-w-4 px-1 text-center',
                      )}
                    >
                      {id === 'fight' ? '' : count > 99 ? '99+' : count}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}

/**
 * The address the installed app starts at (`/companion`): straight into the world used last, or
 * the only world there is, or a short list to choose from.
 */
export function CompanionStart() {
  const { data: session } = useSession();
  const worlds = useWorlds();
  if (worlds.isPending || !session) return <PageSpinner />;
  const list = worlds.data ?? [];
  const last = readLastCompanionWorld(session.user.id);
  const target = list.find((w) => w.slug === last) ?? (list.length === 1 ? list[0] : undefined);
  if (target) return <Navigate to={companionPath(`/w/${target.slug}`)} replace />;
  return (
    <div className="mx-auto max-w-md space-y-3 px-4 py-10">
      <h1 className="font-serif text-2xl font-semibold">At the table</h1>
      {list.length === 0 ? (
        <p className="text-muted-foreground">You are not in a world yet.</p>
      ) : (
        <>
          <p className="text-muted-foreground">Which world are you playing in?</p>
          <ul className="space-y-2">
            {list.map((w) => (
              <li key={w.id}>
                <Link
                  to={companionPath(`/w/${w.slug}`)}
                  className="flex min-h-14 items-center rounded-xl border bg-card px-4 py-3 text-base"
                >
                  {w.name}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export { CompanionPage as Component };
