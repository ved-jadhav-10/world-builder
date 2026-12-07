import { mainUnitIndex, unitTerms, type Currency, type CurrencyUnit } from './schemas/currency';

/*
 * Prices are free text ("5 gp", "2 gp 5 sp", "a favour"). To show one in another currency, the
 * words are read against the world's coins, added up in the world's common measure (a currency's
 * rate is what its main coin is worth in that measure), and written out again in the other
 * currency, using its smaller coins when it has them.
 */

interface Lexicon {
  /** Every word that names a coin, longest first so "gold piece" wins over "gold". */
  terms: { term: string; value: number; currencyId: string }[];
}

const lexicons = new WeakMap<readonly Currency[], Lexicon>();

function lexiconOf(currencies: readonly Currency[]): Lexicon {
  const cached = lexicons.get(currencies);
  if (cached) return cached;
  const terms: Lexicon['terms'] = [];
  const add = (term: string, value: number, currencyId: string) => {
    terms.push({ term, value, currencyId });
    // "5 crowns" as well as "5 crown"; abbreviations stay as written.
    if (term.length > 2 && /[a-z]$/.test(term) && !term.endsWith('s')) {
      terms.push({ term: `${term}s`, value, currencyId });
    }
  };
  for (const currency of currencies) {
    const main = mainUnitIndex(currency);
    currency.units.forEach((unit, index) => {
      const value = currency.rate * unit.value;
      const words = [...unitTerms(unit)];
      if (index === main) words.push(currency.name.trim().toLowerCase());
      for (const word of new Set(words)) {
        // Names are words and may be plural; abbreviations are matched as written.
        if (word === unit.abbreviation.trim().toLowerCase()) {
          terms.push({ term: word, value, currencyId: currency.id });
        } else add(word, value, currency.id);
      }
    });
  }
  terms.sort((a, b) => b.term.length - a.term.length);
  const result = { terms };
  lexicons.set(currencies, result);
  return result;
}

const NUMBER = /^(\d+\s*\/\s*\d+|(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)/;
const SEPARATOR = /^(?:[\s,;+&]|and\b)+/i;

function parseNumber(text: string): { amount: number; length: number } | null {
  const match = NUMBER.exec(text);
  if (!match) return null;
  const raw = match[1]!;
  if (raw.includes('/')) {
    const [top, bottom] = raw.split('/').map((part) => Number(part.trim()));
    if (!bottom) return null;
    return { amount: top! / bottom, length: raw.length };
  }
  return { amount: Number(raw.replace(/,/g, '')), length: raw.length };
}

export interface ParsedPrice {
  /** The total, in the world's common measure (a rate-1 currency's main coin). */
  value: number;
  /** The currencies whose coins the price was written in. */
  currencyIds: string[];
}

/**
 * Reads a price such as "5 gp", "1,200 gold", "2 gp 5 sp" or "3 crowns each" against the world's
 * coins. Only the amounts at the start are read; anything after them is ignored. Returns null
 * when the text does not begin with a number and a known coin ("a favour", "2 swords").
 */
export function parsePrice(text: string, currencies: readonly Currency[]): ParsedPrice | null {
  const { terms } = lexiconOf(currencies);
  if (terms.length === 0) return null;
  let rest = text.trim();
  let value = 0;
  const currencyIds: string[] = [];
  let found = false;
  for (;;) {
    const number = parseNumber(rest);
    if (!number) break;
    const afterNumber = rest.slice(number.length).replace(/^\s+/, '');
    const lower = afterNumber.toLowerCase();
    const hit = terms.find(({ term }) => {
      if (!lower.startsWith(term)) return false;
      const next = lower.charAt(term.length);
      return next === '' || !/[a-z0-9]/.test(next);
    });
    if (!hit) break;
    value += number.amount * hit.value;
    if (!currencyIds.includes(hit.currencyId)) currencyIds.push(hit.currencyId);
    found = true;
    rest = afterNumber.slice(hit.term.length);
    const separator = SEPARATOR.exec(rest);
    if (separator) rest = rest.slice(separator[0].length);
  }
  return found ? { value, currencyIds } : null;
}

const label = (unit: CurrencyUnit) => unit.abbreviation.trim() || unit.name.trim();

const EPSILON = 1e-9;

function formatPlain(amount: number): string {
  return amount.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export interface ShownPrice {
  /** "3 cr 4 sp" or "1.67 cr", with a leading "≈ " when it was rounded. */
  text: string;
  /** True when the amount was rounded to fit the currency's smallest coin or 2 decimals. */
  approximate: boolean;
}

/**
 * Writes an amount (in the world's common measure) in a currency. A currency with several coins
 * is spelled out from the largest coin down and rounded to the nearest of its smallest coin
 * ("≈ 3 cr 4 sp"); one with a single coin gets up to 2 decimals ("≈ 1.67 gp").
 */
export function formatInCurrency(value: number, currency: Currency): ShownPrice {
  const amount = Math.max(0, value) / currency.rate; // in this currency's main coins
  const approx = (rounded: number) => Math.abs(rounded - amount) > EPSILON * Math.max(1, amount);

  if (currency.units.length === 1) {
    const unit = currency.units[0]!;
    const inUnit = amount / unit.value;
    const rounded = Math.round(inUnit * 100) / 100;
    if (inUnit > 0 && rounded === 0) {
      return { text: `< 0.01 ${label(unit)}`, approximate: true };
    }
    const inexact = Math.abs(rounded - inUnit) > EPSILON * Math.max(1, inUnit);
    return {
      text: `${inexact ? '≈ ' : ''}${formatPlain(rounded)} ${label(unit)}`,
      approximate: inexact,
    };
  }

  const coins = [...currency.units].sort((a, b) => b.value - a.value);
  const smallest = coins[coins.length - 1]!;
  let count = Math.round(amount / smallest.value); // how many of the smallest coin
  if (count === 0) {
    const main = currency.units[mainUnitIndex(currency)] ?? smallest;
    return amount > 0
      ? { text: `< 1 ${label(smallest)}`, approximate: true }
      : { text: `0 ${label(main)}`, approximate: false };
  }
  const parts: string[] = [];
  for (const coin of coins) {
    const size = coin.value / smallest.value; // this coin, in smallest coins
    const n = Math.floor(count / size + EPSILON);
    if (n > 0) {
      parts.push(`${formatPlain(n)} ${label(coin)}`);
      count = Math.round((count - n * size) * 1e6) / 1e6;
    }
  }
  const rounded = Math.round(amount / smallest.value) * smallest.value;
  const inexact = approx(rounded);
  return { text: `${inexact ? '≈ ' : ''}${parts.join(' ')}`, approximate: inexact };
}

/**
 * A price's text written in another currency, or null when there is nothing to add: the text is
 * not a price the world's coins can read, the currency is unknown, or the price is already in it.
 */
export function convertPrice(
  priceText: string,
  currencies: readonly Currency[],
  targetId: string,
): ShownPrice | null {
  const target = currencies.find((currency) => currency.id === targetId);
  if (!target) return null;
  const parsed = parsePrice(priceText, currencies);
  if (!parsed) return null;
  if (parsed.currencyIds.every((id) => id === targetId)) return null;
  return formatInCurrency(parsed.value, target);
}
