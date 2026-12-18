import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  blankPf2eStatBlock,
  blankStatBlock,
  hasRole,
  isPf2eStatBlockValue,
  readAnyStatBlock,
  type Pf2eStatBlock,
  type StatBlock,
} from '@atlas/shared';
import { useSystemPack } from '@/api/system-pack-queries';
import { Pf2eStatBlockEditor } from '@/components/pf2e-stat-block-editor';
import { Pf2eStatBlockSheet } from '@/components/pf2e-stat-block-sheet';
import { StatBlockEditor } from '@/components/stat-block-editor';
import { StatBlockSheet } from '@/components/stat-block-sheet';
import { Button } from '@/components/ui/button';
import { useWorld } from '@/lib/world-context';

/**
 * A stat block field: the sheet, with an editor behind an Edit button for people who can edit.
 * The change is saved with the rest of the entry, like any other field. A value marked as a
 * Pathfinder 2e one gets that game's sheet and editor; any other is a D&D 5e one. A new stat
 * block is made for the game system the world has switched on.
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
  const { world } = useWorld();
  // Only the GM may ask which system is on, and only the GM can add a stat block.
  const pack = useSystemPack(world.id, hasRole(world.role, 'editor') && !disabled);
  const [editing, setEditing] = useState(false);
  const stat = readAnyStatBlock(value);
  const blank = () =>
    pack.data?.system === 'pf2e_remaster' ? blankPf2eStatBlock() : blankStatBlock();

  // While editing, the form may hold something half-finished that no longer reads as a stat block.
  if (editing && !disabled && value && typeof value === 'object') {
    return (
      <div id={id} className="space-y-2">
        {isPf2eStatBlockValue(value) ? (
          <Pf2eStatBlockEditor
            value={(stat?.block ?? value) as Pf2eStatBlock}
            onChange={onChange}
          />
        ) : (
          <StatBlockEditor value={(stat?.block ?? value) as StatBlock} onChange={onChange} />
        )}
        <Button variant="outline" size="sm" onClick={() => setEditing(false)}>
          Done editing
        </Button>
      </div>
    );
  }

  if (!stat) {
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
            onChange(blank());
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
      {stat.system === 'pf2e' ? (
        <Pf2eStatBlockSheet block={stat.block} name={entityName} entityId={entityId} />
      ) : (
        <StatBlockSheet block={stat.block} name={entityName} entityId={entityId} />
      )}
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
