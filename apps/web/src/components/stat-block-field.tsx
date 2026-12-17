import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { blankStatBlock, readStatBlock } from '@atlas/shared';
import { StatBlockEditor } from '@/components/stat-block-editor';
import { StatBlockSheet } from '@/components/stat-block-sheet';
import { Button } from '@/components/ui/button';

/**
 * A stat block field: the sheet, with an editor behind an Edit button for people who can edit.
 * The change is saved with the rest of the entry, like any other field.
 */
export function StatBlockField({
  id,
  value,
  onChange,
  disabled,
  entityName,
  entityId,
}: {
  id: string;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled?: boolean;
  entityName?: string;
  entityId?: string;
}) {
  const [editing, setEditing] = useState(false);
  const block = readStatBlock(value);

  // While editing, the form may hold something half-finished that no longer reads as a stat block.
  if (editing && !disabled && value && typeof value === 'object') {
    const draft = block ?? (value as ReturnType<typeof blankStatBlock>);
    return (
      <div id={id} className="space-y-2">
        <StatBlockEditor value={draft} onChange={onChange} />
        <Button variant="outline" size="sm" onClick={() => setEditing(false)}>
          Done editing
        </Button>
      </div>
    );
  }

  if (!block) {
    if (disabled) return null;
    return (
      <div id={id} className="space-y-1.5">
        {value ? (
          <p className="text-sm text-muted-foreground">
            This value is not a stat block that can be read. Replace it to start again.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">No stat block yet.</p>
        )}
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            onChange(blankStatBlock());
            setEditing(true);
          }}
        >
          <Plus /> {value ? 'Replace with a new stat block' : 'Add a stat block'}
        </Button>
      </div>
    );
  }

  return (
    <div id={id} className="space-y-2">
      <StatBlockSheet block={block} name={entityName} entityId={entityId} />
      {disabled ? null : (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            <Pencil /> Edit the stat block
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onChange(null)}>
            <Trash2 /> Remove it
          </Button>
        </div>
      )}
    </div>
  );
}
