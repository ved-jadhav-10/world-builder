import { Plus, Trash2, Variable } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  MAX_VARIABLES_PER_WORLD,
  VARIABLE_KIND_LABELS,
  VARIABLE_KINDS,
  type VariableKind,
  type WorldVariable,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import {
  useCreateVariable,
  useDeleteVariable,
  useUpdateVariable,
  useVariables,
} from '@/api/variable-queries';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Input, Label, NativeSelect } from '@/components/ui/inputs';
import { PageSpinner } from '@/components/ui/misc';
import { useWorld } from '@/lib/world-context';

/** What a variable holds when its kind is changed to this one. */
const STARTING_VALUE: Record<VariableKind, string> = { yes_no: 'false', number: '0', text: '' };

/** The value shown for a variable of this kind, in the control that edits it. */
function ValueControl({
  variable,
  disabled,
  onSave,
}: {
  variable: WorldVariable;
  disabled: boolean;
  onSave: (value: string) => void;
}) {
  if (variable.kind === 'yes_no') {
    return (
      <NativeSelect
        aria-label={`Value of ${variable.name}`}
        className="h-8 w-24"
        value={variable.value}
        disabled={disabled}
        onChange={(event) => onSave(event.target.value)}
      >
        <option value="true">Yes</option>
        <option value="false">No</option>
      </NativeSelect>
    );
  }
  return (
    // Keyed by the saved value, so a change made elsewhere shows up here.
    <Input
      key={variable.value}
      aria-label={`Value of ${variable.name}`}
      className="h-8 w-40"
      type={variable.kind === 'number' ? 'number' : 'text'}
      step="any"
      defaultValue={variable.value}
      disabled={disabled}
      maxLength={200}
      onBlur={(event) => {
        if (event.target.value !== variable.value) onSave(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}

function VariableRow({ variable }: { variable: WorldVariable }) {
  const { world, canEdit } = useWorld();
  const update = useUpdateVariable(world.id);
  const remove = useDeleteVariable(world.id);

  async function save(change: {
    name?: string;
    kind?: VariableKind;
    value?: string;
    note?: string;
  }) {
    try {
      await update.mutateAsync({ id: variable.id, ...change });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  const text = (key: 'name' | 'note', maxLength: number, label: string, className: string) => (
    <Input
      key={`${key}:${variable[key]}`}
      aria-label={`${label} of ${variable.name}`}
      className={className}
      defaultValue={variable[key]}
      maxLength={maxLength}
      disabled={!canEdit}
      onBlur={(event) => {
        const next = event.target.value.trim();
        if (next === variable[key]) return;
        if (key === 'name' && next === '') {
          event.target.value = variable.name;
          return;
        }
        void save({ [key]: next });
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );

  return (
    <li className="space-y-2 rounded-lg border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        {text('name', 40, 'Name', 'h-8 w-44 font-mono text-sm')}
        <NativeSelect
          aria-label={`Kind of ${variable.name}`}
          className="h-8 w-32"
          value={variable.kind}
          disabled={!canEdit}
          onChange={(event) => {
            const kind = event.target.value as VariableKind;
            void save({ kind, value: STARTING_VALUE[kind] });
          }}
        >
          {VARIABLE_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {VARIABLE_KIND_LABELS[kind]}
            </option>
          ))}
        </NativeSelect>
        <ValueControl
          variable={variable}
          disabled={!canEdit}
          onSave={(value) => void save({ value })}
        />
        <span className="ml-auto text-xs text-muted-foreground">
          {variable.entryCount === 0
            ? 'Not used yet'
            : `Used in ${variable.entryCount} ${variable.entryCount === 1 ? 'entry' : 'entries'}`}
        </span>
        {canEdit ? (
          <ConfirmDialog
            title={`Delete ${variable.name}?`}
            description={
              variable.entryCount > 0
                ? `${variable.entryCount} ${variable.entryCount === 1 ? 'entry reads' : 'entries read'} it. Blocks that use it will count it as false from now on.`
                : 'No entry reads it.'
            }
            confirmLabel="Delete variable"
            onConfirm={async () => {
              try {
                await remove.mutateAsync(variable.id);
                toast.success(`${variable.name} deleted`);
              } catch (error) {
                toast.error(errorMessage(error));
                throw error;
              }
            }}
            trigger={
              <Button variant="ghost" size="icon" aria-label={`Delete ${variable.name}`}>
                <Trash2 />
              </Button>
            }
          />
        ) : null}
      </div>
      {text('note', 300, 'Note', 'h-8 text-xs')}
    </li>
  );
}

/** World settings › Variables: flags and numbers that "show only when" blocks in articles read. */
export function VariablesPage() {
  const { world, base, canEdit, previewing } = useWorld();
  const list = useVariables(world.id, canEdit);
  const create = useCreateVariable(world.id);
  const [kind, setKind] = useState<VariableKind>('yes_no');

  async function onAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      await create.mutateAsync({
        name: String(data.get('name') ?? ''),
        kind,
        value:
          kind === 'yes_no'
            ? String(data.get('yesno') ?? 'false')
            : String(data.get('value') ?? ''),
        note: String(data.get('note') ?? ''),
      });
      form.reset();
      toast.success('Variable added');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function addMissing(name: string) {
    try {
      await create.mutateAsync({ name, kind: 'yes_no', value: 'false', note: '' });
      toast.success(`${name} added, set to No`);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <div className="max-w-3xl space-y-8">
      <div>
        <Link to={`${base}/settings`} className="text-xs text-muted-foreground hover:underline">
          World settings
        </Link>
        <h1 className="mt-1 flex items-center gap-2 font-serif text-2xl font-semibold">
          <Variable className="size-5" /> Variables
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Flags and numbers for the whole world, like <code>war_started</code> = Yes or{' '}
          <code>year</code> = 3. In an article, the &ldquo;Show only when&rdquo; block shows its
          text only while its condition holds, for example <code>war_started</code>,{' '}
          <code>not war_started</code>, <code>year &gt;= 3</code> or{' '}
          <code>faction = &quot;Red&quot; and (year &gt; 1 or siege)</code>. Players never see the
          variables, only the text they decide. A name that does not exist counts as false.
        </p>
      </div>

      {!canEdit ? (
        <p className="text-sm text-muted-foreground">
          {previewing
            ? 'Switch back to your own view to see these.'
            : 'Only the world’s GMs can see variables.'}
        </p>
      ) : list.isError ? (
        <p className="text-sm text-destructive">{errorMessage(list.error)}</p>
      ) : !list.data ? (
        <PageSpinner />
      ) : (
        <>
          {list.data.missing.length > 0 ? (
            <section className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/5 p-4">
              <h2 className="text-sm font-medium">Used in articles, but not set up</h2>
              <p className="text-xs text-muted-foreground">
                These names appear in conditions and count as false until you add them.
              </p>
              <ul className="space-y-1">
                {list.data.missing.map((item) => (
                  <li key={item.name} className="flex items-center gap-2 text-sm">
                    <code>{item.name}</code>
                    <span className="text-xs text-muted-foreground">
                      in {item.entryCount} {item.entryCount === 1 ? 'entry' : 'entries'}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="ml-auto"
                      onClick={() => void addMissing(item.name)}
                    >
                      <Plus /> Add as Yes or no
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {list.data.variables.length > 0 ? (
            <ul className="space-y-3">
              {list.data.variables.map((variable) => (
                <VariableRow key={variable.id} variable={variable} />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No variables yet. Add the first below.</p>
          )}

          {list.data.variables.length < MAX_VARIABLES_PER_WORLD ? (
            <form onSubmit={onAdd} className="space-y-3 rounded-lg border border-dashed p-4">
              <h2 className="text-sm font-medium">Add a variable</h2>
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="variable-name">Name</Label>
                  <Input
                    id="variable-name"
                    name="name"
                    required
                    maxLength={40}
                    className="w-44 font-mono"
                    placeholder="war_started"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="variable-kind">Kind</Label>
                  <NativeSelect
                    id="variable-kind"
                    className="w-36"
                    value={kind}
                    onChange={(event) => setKind(event.target.value as VariableKind)}
                  >
                    {VARIABLE_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {VARIABLE_KIND_LABELS[k]}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="variable-value">Value</Label>
                  {kind === 'yes_no' ? (
                    <NativeSelect id="variable-value" name="yesno" className="w-24">
                      <option value="false">No</option>
                      <option value="true">Yes</option>
                    </NativeSelect>
                  ) : (
                    <Input
                      id="variable-value"
                      name="value"
                      className="w-40"
                      type={kind === 'number' ? 'number' : 'text'}
                      step="any"
                      defaultValue={kind === 'number' ? '0' : ''}
                      maxLength={200}
                      required={kind === 'number'}
                    />
                  )}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="variable-note">Note (only you see it)</Label>
                <Input
                  id="variable-note"
                  name="note"
                  maxLength={300}
                  placeholder="Set to Yes once the border falls"
                />
              </div>
              <Button type="submit" disabled={create.isPending}>
                <Plus /> Add variable
              </Button>
            </form>
          ) : (
            <p className="text-xs text-muted-foreground">
              A world can have {MAX_VARIABLES_PER_WORLD} variables. Delete one to add another.
            </p>
          )}
        </>
      )}
    </div>
  );
}

export { VariablesPage as Component };
