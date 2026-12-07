import { z } from 'zod';

/** How many currencies a world defines, and how many coins (denominations) each can have. */
export const MAX_CURRENCIES = 12;
export const MAX_CURRENCY_UNITS = 8;

/** Nothing is worth less, or more, than this once the numbers are multiplied out. */
const MIN_AMOUNT = 1e-9;
const MAX_AMOUNT = 1e12;

/**
 * One coin of a currency: "silver piece", "sp". `value` is how many of the currency's main coin
 * it is worth, so the main coin itself is 1, a silver piece is 0.1 and a platinum piece is 10.
 */
export const currencyUnitSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(40),
  abbreviation: z.string().trim().max(10).default(''),
  value: z.number().min(MIN_AMOUNT, 'Must be more than 0').max(MAX_AMOUNT),
});
export type CurrencyUnit = z.infer<typeof currencyUnitSchema>;

/**
 * A way of paying. `rate` is what its main coin is worth in the world's common measure (a gold
 * piece is 1, an imperial crown of three gold pieces is 3). Hidden currencies are never sent to
 * players, so they cannot see prices converted into them.
 */
export const currencySchema = z.object({
  /** Stays the same when the currency is renamed, so remembered choices keep working. */
  id: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[A-Za-z0-9_-]+$/, 'Use letters and numbers only'),
  name: z.string().trim().min(1, 'Name is required').max(60),
  rate: z.number().min(MIN_AMOUNT, 'Must be more than 0').max(MAX_AMOUNT),
  hidden: z.boolean().default(false),
  units: z.array(currencyUnitSchema).min(1, 'Add at least one coin').max(MAX_CURRENCY_UNITS),
});
export type Currency = z.infer<typeof currencySchema>;

/** The coin worth exactly one main coin: what the currency's rate is the rate of. */
export const mainUnitIndex = (currency: Pick<Currency, 'units'>): number =>
  currency.units.findIndex((unit) => Math.abs(unit.value - 1) < 1e-9);

/** The words a price can use for a coin: its name and abbreviation, in lower case. */
export function unitTerms(unit: Pick<CurrencyUnit, 'name' | 'abbreviation'>): string[] {
  return [unit.name, unit.abbreviation].map((t) => t.trim().toLowerCase()).filter(Boolean);
}

export const currencySetSchema = z
  .object({ currencies: z.array(currencySchema).max(MAX_CURRENCIES) })
  .superRefine(({ currencies }, ctx) => {
    const ids = new Set<string>();
    const names = new Set<string>();
    // Which coin each word belongs to, so "sp" cannot mean two different things.
    const owners = new Map<string, string>();
    const claim = (term: string, owner: string, path: (string | number)[]) => {
      if (!term) return;
      const existing = owners.get(term);
      if (existing === undefined) owners.set(term, owner);
      else if (existing !== owner) {
        ctx.addIssue({
          code: 'custom',
          path,
          message: `"${term}" is already used for another coin`,
        });
      }
    };
    currencies.forEach((currency, i) => {
      if (ids.has(currency.id)) {
        ctx.addIssue({ code: 'custom', path: ['currencies', i, 'id'], message: 'Duplicate id' });
      }
      ids.add(currency.id);
      const lowerName = currency.name.toLowerCase();
      if (names.has(lowerName)) {
        ctx.addIssue({
          code: 'custom',
          path: ['currencies', i, 'name'],
          message: 'Two currencies have the same name',
        });
      }
      names.add(lowerName);
      const main = mainUnitIndex(currency);
      if (main < 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['currencies', i, 'units'],
          message: 'One coin must be worth 1, the main coin the rate is for',
        });
      }
      // Saying the currency's name ("5 gold") means its main coin.
      claim(lowerName, `${i}:${main}`, ['currencies', i, 'name']);
      currency.units.forEach((unit, j) => {
        unitTerms(unit).forEach((term) => claim(term, `${i}:${j}`, ['currencies', i, 'units', j]));
        if (j !== main && Math.abs(unit.value - 1) < 1e-9) {
          ctx.addIssue({
            code: 'custom',
            path: ['currencies', i, 'units', j, 'value'],
            message: 'Only one coin can be worth 1',
          });
        }
      });
    });
  });
export type CurrencySet = z.infer<typeof currencySetSchema>;
export type CurrencySetInput = z.input<typeof currencySetSchema>;
