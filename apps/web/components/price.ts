import { MAX_PRICE_MINOR } from '../lib/market/types.ts';

/**
 * Money, read from a person and written back to one.
 *
 * A price crosses two boundaries in this app: a human types major units
 * (pounds) and the store keeps integer minor units (pence). Both crossings live
 * here so they cannot disagree — the same currency decides how many decimal
 * places to accept and how many to print.
 *
 * Reading is done on the digits, never through a float. `Math.round(19.99 *
 * 100)` happens to give 1999, which is exactly what makes it dangerous: it
 * looks correct until a value where it is not, and money is the last place to
 * find that out. Concatenating the digits cannot drift at all.
 */

/**
 * Formatted in the page's own language rather than the visitor's, for the same
 * reason TrackResult fixes its date locale: the market index renders on the
 * server, and a locale the server and the browser disagree about would print
 * two different prices for one listing.
 */
const LOCALE = 'en-GB';

const FORMATTERS = new Map<string, Intl.NumberFormat>();

function formatterFor(currency: string): Intl.NumberFormat | null {
  const code = currency.trim().toUpperCase();

  const known = FORMATTERS.get(code);
  if (known !== undefined) return known;

  let made: Intl.NumberFormat;
  try {
    made = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: code });
  } catch {
    // Intl refuses a code that is not three letters. A listing carrying one is
    // already wrong, but a market page is not the place to throw over it.
    return null;
  }

  FORMATTERS.set(code, made);
  return made;
}

/**
 * How many decimal places this currency actually has.
 *
 * Not always two: XAF has none, so 1000 XAF is 1000 minor units, not 100000.
 * Asking Intl rather than assuming keeps this in step with what gets printed.
 */
export function fractionDigitsFor(currency: string): number {
  return formatterFor(currency)?.resolvedOptions().maximumFractionDigits ?? 2;
}

export function formatPrice(minor: number, currency: string): string {
  const format = formatterFor(currency);
  if (format === null) return `${minor} ${currency.trim().toUpperCase()}, in minor units`;

  // Dividing is safe where multiplying was not: the quotient is only ever read
  // by a formatter that rounds to the currency's own decimal places.
  return format.format(minor / 10 ** fractionDigitsFor(currency));
}

/**
 * What the price field says, once it has been read.
 *
 * A refusal carries the sentence to show the person, because there is only one
 * useful thing to say about a price that will not parse and it depends on why.
 */
export type PriceReading =
  | { readonly ok: true; readonly minor: number | null }
  | { readonly ok: false; readonly reason: string };

/** Digits, then at most one point, then digits. No symbols, no separators. */
const DECIMAL = /^(\d+)(?:\.(\d*))?$/;

/**
 * Read a typed price into the integer minor units the store keeps.
 *
 * An empty field is not a refusal: a track published with no price is a track
 * the maker has not priced, which the contract carries as null.
 */
export function readPrice(input: string, currency: string): PriceReading {
  const typed = input.trim();
  if (typed === '') return { ok: true, minor: null };

  const parts = DECIMAL.exec(typed);
  if (parts === null) {
    return {
      ok: false,
      reason: 'Write the price in digits, with at most one decimal point — 19.99, not £19.99.',
    };
  }

  const code = currency.trim().toUpperCase();
  const digits = fractionDigitsFor(code);
  const whole = parts[1] ?? '';
  const fraction = parts[2] ?? '';

  // Refused rather than rounded. Someone who typed a third decimal meant
  // something by it, and quietly charging them a different number is worse
  // than telling them the currency cannot hold it.
  if (fraction.length > digits) {
    return {
      ok: false,
      reason:
        digits === 0
          ? `${code} has no decimal places, so ${typed} is not a price in it.`
          : `${code} prices go to ${digits} decimal places, and ${typed} has ${fraction.length}.`,
    };
  }

  const minor = Number(`${whole}${fraction.padEnd(digits, '0')}`);

  if (!Number.isSafeInteger(minor)) {
    return { ok: false, reason: 'That is more digits than a price can hold.' };
  }

  if (minor > MAX_PRICE_MINOR) {
    return {
      ok: false,
      reason: `The market refuses anything over ${formatPrice(MAX_PRICE_MINOR, code)}, on the grounds that it is more likely a typo than a price.`,
    };
  }

  return { ok: true, minor };
}
