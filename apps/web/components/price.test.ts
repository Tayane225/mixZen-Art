import { describe, expect, it } from 'vitest';

import { formatPrice, fractionDigitsFor, readPrice } from './price.ts';

describe('readPrice', () => {
  it('reads pounds and pence into exact minor units', () => {
    expect(readPrice('19.99', 'GBP')).toEqual({ ok: true, minor: 1999 });
  });

  it('reads a price whose float multiplication drifts below the right integer', () => {
    // 0.29 * 100 is 28.999999999999996. Anything that truncates that pays 28p.
    expect(readPrice('0.29', 'GBP')).toEqual({ ok: true, minor: 29 });
  });

  it('pads a single decimal place out to the currency width', () => {
    expect(readPrice('5.5', 'GBP')).toEqual({ ok: true, minor: 550 });
  });

  it('reads a currency with no minor unit as whole units', () => {
    expect(readPrice('1000', 'XAF')).toEqual({ ok: true, minor: 1000 });
  });

  it('treats an empty field as unpriced rather than as zero', () => {
    expect(readPrice('   ', 'GBP')).toEqual({ ok: true, minor: null });
  });

  it('refuses more decimal places than the currency has', () => {
    expect(readPrice('19.995', 'GBP').ok).toBe(false);
  });

  it('refuses any decimals in a currency that has none', () => {
    expect(readPrice('1.5', 'XAF').ok).toBe(false);
  });

  it('refuses a price written with its symbol', () => {
    expect(readPrice('£19.99', 'GBP').ok).toBe(false);
  });

  it('accepts the highest price the market allows', () => {
    expect(readPrice('10000.00', 'GBP')).toEqual({ ok: true, minor: 1_000_000 });
  });

  it('refuses a price above that ceiling', () => {
    expect(readPrice('10000.01', 'GBP').ok).toBe(false);
  });
});

describe('formatPrice', () => {
  it('prints minor units back as the amount that was typed', () => {
    expect(formatPrice(1999, 'GBP')).toBe('£19.99');
  });

  it('prints a currency with no minor unit without decimals', () => {
    expect(formatPrice(1000, 'XAF')).not.toContain('.');
  });

  it('says so rather than throwing when Intl does not know the currency', () => {
    expect(formatPrice(1999, 'ZZ')).toContain('minor units');
  });
});

describe('fractionDigitsFor', () => {
  it('knows XAF has no minor unit', () => {
    expect(fractionDigitsFor('XAF')).toBe(0);
  });
});
