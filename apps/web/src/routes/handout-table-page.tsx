import { ArrowLeft, Maximize } from 'lucide-react';
import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router';
import { handoutImageUrl, useHandouts } from '@/api/handout-queries';
import { Button } from '@/components/ui/button';
import { EmptyState, PageSpinner } from '@/components/ui/misc';
import { useWorld } from '@/lib/world-context';

/**
 * One handout, large and alone, for a screen the whole table can see: the picture as big as it
 * fits and the text under it. It has no sidebar or other app chrome, and only the GM can open
 * it. Showing it here does not reveal it in the players' own apps; that is Show to players.
 */
export function HandoutTablePage() {
  const { handoutId = '' } = useParams();
  const { world, base, audience } = useWorld();
  const navigate = useNavigate();
  const isGm = audience === 'gm';
  const { data, isPending } = useHandouts(world.id, { enabled: isGm });
  const handout = data?.find((h) => h.id === handoutId) ?? null;

  const leave = () => {
    // A window opened from the Handouts page can close itself; any other goes back to the list.
    window.close();
    void navigate(`${base}/handouts`);
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.fullscreenElement) leave();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!isGm) {
    return (
      <div className="mx-auto max-w-md px-4 py-24">
        <EmptyState title="This view is for the GM">
          <p>Only the GM can put a handout on the table. Switch back to your own view to use it.</p>
        </EmptyState>
      </div>
    );
  }
  if (isPending) return <PageSpinner />;
  if (!handout) {
    return (
      <div className="mx-auto max-w-md px-4 py-24">
        <EmptyState title="Handout not found">
          <p>It may have been deleted.</p>
          <Button variant="outline" className="mt-4" onClick={leave}>
            Back to handouts
          </Button>
        </EmptyState>
      </div>
    );
  }

  return (
    <main
      aria-label={handout.title}
      className="flex min-h-dvh flex-col items-center justify-center gap-8 bg-background px-6 py-10"
    >
      {/* Quiet controls for the GM; they fade in when the pointer or keyboard reaches them. */}
      <div className="fixed left-3 top-3 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 hover:opacity-100">
        <Button variant="outline" size="sm" onClick={leave}>
          <ArrowLeft /> Back
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void document.documentElement.requestFullscreen?.()}
        >
          <Maximize /> Full screen
        </Button>
      </div>
      <h1 className="sr-only">{handout.title}</h1>
      {handout.hasImage ? (
        <img
          src={handoutImageUrl(world.id, handout)}
          alt={handout.title}
          className="max-h-[75dvh] max-w-full rounded-lg border object-contain shadow-lg"
        />
      ) : null}
      {handout.body ? (
        <p className="max-w-3xl whitespace-pre-wrap text-center font-serif text-2xl leading-relaxed sm:text-3xl">
          {handout.body}
        </p>
      ) : null}
      {!handout.hasImage && !handout.body ? (
        <p className="text-lg text-muted-foreground">{handout.title}</p>
      ) : null}
    </main>
  );
}

export { HandoutTablePage as Component };
