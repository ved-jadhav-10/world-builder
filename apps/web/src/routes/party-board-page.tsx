import { Navigate, useParams } from 'react-router';
import { BoardListView, ThreadView } from '@/components/party-board-views';
import { useWorld } from '@/lib/world-context';

/** The party board: where the people of a world talk between sessions. */
export function PartyBoardPage() {
  const { base, audience } = useWorld();
  // The public wiki has no part in the board (a GM previewing as the public sees nothing).
  if (audience === 'public') return <Navigate to={base} replace />;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <p className="text-sm font-medium text-muted-foreground">Between sessions</p>
        <h1 className="font-serif text-3xl font-semibold">Party board</h1>
        <p className="mt-1 text-muted-foreground">
          Letters in character, plans, theories and recaps, kept in one place for everyone in this
          world.
        </p>
      </div>
      <BoardListView hrefFor={(id, post) => `${base}/board/${id}${post ? `?post=${post}` : ''}`} />
    </div>
  );
}

export function PartyThreadPage() {
  const { base, audience } = useWorld();
  const { threadId } = useParams();
  if (audience === 'public' || !threadId) return <Navigate to={`${base}/board`} replace />;
  return (
    <div className="mx-auto max-w-3xl">
      <ThreadView threadId={threadId} backHref={`${base}/board`} />
    </div>
  );
}

export { PartyBoardPage as Component };
