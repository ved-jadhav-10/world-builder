import { useMemo } from 'react';
import { useCurrencies } from '@/api/currency-queries';
import { activePriceCurrency, useSavedPriceCurrency } from '@/lib/price-prefs';
import { useWorld } from '@/lib/world-context';

/** The currencies this viewer may see, the one they chose for showing prices, and how to change it. */
export function usePriceCurrency() {
  const { world } = useWorld();
  const { data } = useCurrencies(world.id);
  const [saved, setSaved] = useSavedPriceCurrency(world.id);
  const currencies = useMemo(() => data?.currencies ?? [], [data]);
  const activeId = activePriceCurrency(
    saved,
    currencies.map((c) => c.id),
  );
  return { currencies, activeId, setActive: setSaved };
}
