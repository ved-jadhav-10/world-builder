import { Plus, Trash2 } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  currencySetSchema,
  formatInCurrency,
  mainUnitIndex,
  MAX_CURRENCIES,
  MAX_CURRENCY_UNITS,
  parsePrice,
  type Currency,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useCurrencies, useSaveCurrencies } from '@/api/currency-queries';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/inputs';
import { PageSpinner } from '@/components/ui/misc';
import { useWorld } from '@/lib/world-context';

const num = (value: string, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const newId = () => `c${Math.random().toString(36).slice(2, 10)}`;

/** A currency to start from: gold at 1, with silver and copper below it. */
function goldCurrency(): Currency {
  return {
    id: newId(),
    name: 'Gold',
    rate: 1,
    hidden: false,
    units: [
      { name: 'gold piece', abbreviation: 'gp', value: 1 },
      { name: 'silver piece', abbreviation: 'sp', value: 0.1 },
      { name: 'copper piece', abbreviation: 'cp', value: 0.01 },
    ],
  };
}

function blankCurrency(count: number): Currency {
  return {
    id: newId(),
    name: `Currency ${count + 1}`,
    rate: 1,
    hidden: false,
    units: [{ name: 'coin', abbreviation: '', value: 1 }],
  };
}

function Section({
  title,
  hint,
  children,
  action,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-serif text-lg font-semibold">{title}</h2>
          {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function CurrencyCard({
  currency,
  index,
  onChange,
  onRemove,
}: {
  currency: Currency;
  index: number;
  onChange: (next: Currency) => void;
  onRemove: () => void;
}) {
  const main = mainUnitIndex(currency);
  const mainName = currency.units[main]?.name || 'main coin';
  const setUnit = (at: number, patch: Partial<Currency['units'][number]>) =>
    onChange({
      ...currency,
      units: currency.units.map((unit, i) => (i === at ? { ...unit, ...patch } : unit)),
    });
  const n = index + 1;
  return (
    <li className="space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-40 flex-1 space-y-1.5">
          <Label htmlFor={`currency-${currency.id}-name`}>Name</Label>
          <Input
            id={`currency-${currency.id}-name`}
            value={currency.name}
            maxLength={60}
            onChange={(event) => onChange({ ...currency, name: event.target.value })}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`currency-${currency.id}-rate`}>One {mainName} is worth</Label>
          <Input
            id={`currency-${currency.id}-rate`}
            type="number"
            step="any"
            min={0}
            className="w-28"
            value={currency.rate}
            onChange={(event) => onChange({ ...currency, rate: num(event.target.value) })}
          />
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input
            type="checkbox"
            checked={currency.hidden}
            onChange={(event) => onChange({ ...currency, hidden: event.target.checked })}
          />
          Hide from players
        </label>
        <Button type="button" variant="ghost" size="icon-sm" onClick={onRemove}>
          <Trash2 />
          <span className="sr-only">Remove currency {n}</span>
        </Button>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">Coins</p>
        <p className="text-xs text-muted-foreground">
          One coin is worth 1: the main coin the rate above is for. The others are worth a number of
          that coin, like 0.1 for a tenth or 10 for ten.
        </p>
        <ul className="space-y-2">
          {currency.units.map((unit, at) => (
            <li key={at} className="flex flex-wrap items-center gap-2">
              <Input
                aria-label={`Currency ${n} coin ${at + 1} name`}
                placeholder="Name"
                className="w-44"
                maxLength={40}
                value={unit.name}
                onChange={(event) => setUnit(at, { name: event.target.value })}
              />
              <Input
                aria-label={`Currency ${n} coin ${at + 1} short form`}
                placeholder="Short form"
                className="w-24"
                maxLength={10}
                value={unit.abbreviation}
                onChange={(event) => setUnit(at, { abbreviation: event.target.value })}
              />
              <span className="text-sm text-muted-foreground">worth</span>
              <Input
                type="number"
                step="any"
                min={0}
                aria-label={`Currency ${n} coin ${at + 1} worth, in ${mainName}`}
                className="w-24"
                value={unit.value}
                onChange={(event) => setUnit(at, { value: num(event.target.value) })}
              />
              <span className="text-sm text-muted-foreground">
                {at === main ? '(the main coin)' : `× the ${mainName}`}
              </span>
              {currency.units.length > 1 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() =>
                    onChange({ ...currency, units: currency.units.filter((_, i) => i !== at) })
                  }
                >
                  <Trash2 />
                  <span className="sr-only">
                    Remove coin {at + 1} from currency {n}
                  </span>
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={currency.units.length >= MAX_CURRENCY_UNITS}
          onClick={() =>
            onChange({
              ...currency,
              units: [...currency.units, { name: '', abbreviation: '', value: 0.1 }],
            })
          }
        >
          <Plus /> Add a coin
        </Button>
      </div>
    </li>
  );
}

/** Type a price and see it in every currency, so the rates can be checked as they are set. */
function TryAPrice({ currencies }: { currencies: Currency[] }) {
  const [text, setText] = useState('5 gp');
  const rows = useMemo(() => {
    const parsed = parsePrice(text, currencies);
    return parsed
      ? currencies.map((currency) => ({
          id: currency.id,
          name: currency.name,
          text: formatInCurrency(parsed.value, currency).text,
        }))
      : null;
  }, [text, currencies]);
  return (
    <Section
      title="Try a price"
      hint="Type a price the way you write it on a ware, such as 5 gp or 2 gp 5 sp."
    >
      <Input
        aria-label="A price to try"
        className="max-w-xs"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {rows === null ? (
        <p className="text-sm text-muted-foreground">
          {text.trim() ? 'Those words are not one of your coins yet.' : 'Nothing typed yet.'}
        </p>
      ) : (
        <dl className="space-y-1 text-sm">
          {rows.map((row) => (
            <div key={row.id} className="flex gap-2">
              <dt className="w-40 shrink-0 text-muted-foreground">{row.name}</dt>
              <dd>{row.text}</dd>
            </div>
          ))}
        </dl>
      )}
    </Section>
  );
}

function Editor({ initial }: { initial: Currency[] }) {
  const { world, base } = useWorld();
  const save = useSaveCurrencies(world.id);
  const [draft, setDraft] = useState<Currency[]>(initial);
  const [dirty, setDirty] = useState(false);
  const change = (next: Currency[]) => {
    setDraft(next);
    setDirty(true);
  };

  const parsed = currencySetSchema.safeParse({ currencies: draft });
  const problem = parsed.success
    ? null
    : (() => {
        const issue = parsed.error.issues[0]!;
        const [, at, ...rest] = issue.path;
        const where = typeof at === 'number' ? `Currency ${at + 1}${rest.length ? ': ' : ''}` : '';
        return `${where}${issue.message}`;
      })();

  async function onSave() {
    if (!parsed.success) return;
    try {
      await save.mutateAsync(parsed.data);
      setDirty(false);
      toast.success('Currencies saved');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link
          to={`${base}/settings`}
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          ← Settings
        </Link>
        <h1 className="mt-1 font-serif text-3xl font-semibold">Currencies</h1>
        <p className="mt-1 text-muted-foreground">
          Say what the coins in {world.name} are and how they compare. A price on a ware is plain
          text, like 5 gp. Once the coins are set, anyone can have a price shown in another
          currency, such as 5 gp as 1 crown and 8 pennies. Choose how much each is worth by
          comparing them to each other: if a gold piece is 1, an imperial crown of three gold pieces
          is 3.
        </p>
      </div>

      <Section
        title="Currencies"
        action={
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={draft.length >= MAX_CURRENCIES}
              onClick={() => change([...draft, goldCurrency()])}
            >
              <Plus /> Gold, silver and copper
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={draft.length >= MAX_CURRENCIES}
              onClick={() => change([...draft, blankCurrency(draft.length)])}
            >
              <Plus /> Add a currency
            </Button>
          </div>
        }
      >
        {draft.length === 0 ? (
          <p className="text-sm text-muted-foreground">No currencies yet.</p>
        ) : (
          <ul className="space-y-3">
            {draft.map((currency, index) => (
              <CurrencyCard
                key={currency.id}
                currency={currency}
                index={index}
                onChange={(next) => change(draft.map((c, i) => (i === index ? next : c)))}
                onRemove={() => change(draft.filter((_, i) => i !== index))}
              />
            ))}
          </ul>
        )}
      </Section>

      {parsed.success && parsed.data.currencies.length > 0 ? (
        <TryAPrice currencies={parsed.data.currencies} />
      ) : null}

      <div className="sticky bottom-0 -mx-1 flex flex-wrap items-center gap-3 border-t bg-background/95 px-1 py-3 backdrop-blur">
        <Button onClick={onSave} disabled={!parsed.success || !dirty || save.isPending}>
          Save currencies
        </Button>
        {problem ? (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        ) : dirty ? (
          <p className="text-sm text-muted-foreground">Unsaved changes</p>
        ) : null}
      </div>
    </div>
  );
}

export function CurrenciesPage() {
  const { world, base, canEdit } = useWorld();
  const { data, isPending } = useCurrencies(world.id);
  if (!canEdit) {
    return (
      <p className="text-sm text-muted-foreground">
        Only a GM sets the currencies.{' '}
        <Link to={base} className="underline">
          Back to the codex
        </Link>
      </p>
    );
  }
  if (isPending || !data) return <PageSpinner />;
  return <Editor initial={structuredClone(data.currencies)} />;
}

export { CurrenciesPage as Component };
