import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  ReactFlow,
  ReactFlowProvider,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { RotateCcw, X } from 'lucide-react';
import { useMemo } from 'react';
import { useBoardRevision } from '@/api/board-history-queries';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/misc';
import { timeAgo } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';
import { BoardContext, type BoardContextValue } from './context';
import { toEdge, toNode, withFacingSides } from './convert';
import { boardNodeTypes } from './node-types';
import { useTheme } from './use-theme';

const noop = () => {};

/**
 * An older version of the board, drawn over the canvas (up to the History panel, which stays in
 * view, so the Restore and Back buttons are always reachable) and read-only: nothing can be moved,
 * selected, connected or commented on, and nothing here is saved. The board underneath is
 * untouched. Restoring is the one button that changes anything.
 */
export function BoardVersionPreview({
  boardId,
  revisionId,
  onClose,
  onRestore,
}: {
  boardId: string;
  revisionId: string;
  onClose: () => void;
  onRestore: () => Promise<void>;
}) {
  const { world, base, typeById } = useWorld();
  const theme = useTheme();
  const detail = useBoardRevision(world.id, boardId, revisionId);
  const board = detail.data?.board;

  const nodes = useMemo(() => (board ? board.doc.items.map((item) => toNode(item)) : []), [board]);
  const edges = useMemo(
    () => withFacingSides(nodes, board ? board.doc.links.map(toEdge) : []),
    [nodes, board],
  );
  const context: BoardContextValue | null = useMemo(
    () =>
      board
        ? {
            worldId: world.id,
            boardId,
            base,
            editable: false,
            shared: false,
            entries: board.entries,
            images: board.images,
            excerpts: board.excerpts,
            typeById,
            update: noop,
            remove: noop,
            duplicate: noop,
            setExpanded: noop,
            pullColours: noop,
            commenting: null,
          }
        : null,
    [board, world.id, boardId, base, typeById],
  );

  return (
    <div
      className="absolute inset-y-0 left-0 right-0 z-10 flex flex-col bg-background sm:right-80"
      aria-label="An older version"
    >
      <div className="flex flex-wrap items-center gap-2 border-b bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:bg-amber-950/40 dark:text-amber-100">
        <p className="min-w-0 flex-1 max-sm:basis-full">
          {detail.data ? (
            <>
              Looking at an older version, saved {timeAgo(detail.data.createdAt)}
              {detail.data.author ? ` by ${detail.data.author}` : ''}
              {detail.data.label ? `: “${detail.data.label}”` : ''}. You cannot change it here.
            </>
          ) : (
            'Opening an older version…'
          )}
        </p>
        <ConfirmDialog
          trigger={
            <Button size="sm" disabled={!detail.data}>
              <RotateCcw /> Restore this version
            </Button>
          }
          title="Restore this version?"
          description="The board goes back to how it was. What it says now is kept as a version first, so you can come back to it."
          confirmLabel="Restore"
          destructive={false}
          onConfirm={onRestore}
        />
        <Button size="sm" variant="outline" onClick={onClose}>
          <X /> <span className="sm:hidden">Back to versions</span>
          <span className="max-sm:hidden">Back to the board</span>
        </Button>
      </div>
      <div className="relative min-h-0 flex-1">
        {detail.isError ? (
          <p className="p-6 text-sm text-muted-foreground">This version could not be opened.</p>
        ) : !context ? (
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        ) : (
          <BoardContext.Provider value={context}>
            <ReactFlowProvider>
              <ReactFlow
                className="board-flow"
                data-editable={false}
                colorMode={theme}
                nodes={nodes}
                edges={edges}
                nodeTypes={boardNodeTypes}
                connectionMode={ConnectionMode.Loose}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable={false}
                edgesFocusable={false}
                deleteKeyCode={null}
                minZoom={0.1}
                maxZoom={3}
                fitView
                fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
                proOptions={{ hideAttribution: false }}
              >
                <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} />
                <Controls showInteractive={false} position="bottom-left" />
              </ReactFlow>
            </ReactFlowProvider>
          </BoardContext.Provider>
        )}
      </div>
    </div>
  );
}
