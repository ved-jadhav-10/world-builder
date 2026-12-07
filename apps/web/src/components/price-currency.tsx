import { useMemo } from 'react';
import { convertPrice, type Currency } from '@atlas/shared';
import { NativeSelect } from '@/components/ui/inputs';
import { usePriceCurrency } from '@/lib/use-price-currency';
import { useWorld } from '@/lib/world-context';

/** "Show prices in…": a choice of the world's currencies, remembered in this browser. */
export function PriceCurrencyPicker({ className }: { className?: string }) {
  const { currencies, activeId, setActive } = usePriceCurrency();
  const { canEdit } = useWorld();
  if (currencies.length === 0) return null;
  return (
    <label className={`flex items-center gap-2 text-xs text-muted-foreground ${className ?? ''}`}>
      Also show prices in
      <NativeSelect
        className="h-8 w-auto text-[13px]"
        value={activeId}
        onChange={(event) => setActive(event.target.value)}
      >
        <option value="">Nothing: as written</option>
        {currencies.map((currency) => (
          <option key={currency.id} value={currency.id}>
            {currency.name}
            {canEdit && currency.hidden ? ' (hidden from players)' : ''}
          </option>
        ))}
      </NativeSelect>
    </label>
  );
}

/** A price written in the chosen currency ("≈ 3 cr 4 sp"); nothing if there is nothing to add. */
export function ConvertedPrice({ price, className }: { price: string; className?: string }) {
  const { currencies, activeId } = usePriceCurrency();
  const shown = useMemo(
    () =>
      activeId && price.trim() ? convertPrice(price, currencies as Currency[], activeId) : null,
    [price, currencies, activeId],
  );
  if (!shown) return null;
  return (
    <span
      className={className}
      title="Worked out from this world's exchange rates"
      data-testid="converted-price"
    >
      {shown.text}
    </span>
  );
}
