/**
 * @fileoverview Tests for the schema pieces that read the upstream's sparse JSON.
 * @module tests/services/owid/upstream-schema.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  annotationRecords,
  optionalMarkdown,
  optionalNumber,
  optionalText,
} from '@/services/owid/upstream-schema.js';

describe('text', () => {
  it.each([[undefined], [null], [''], [' \n ']])('reads %j as not given', (value) => {
    expect(optionalText.parse(value)).toBeUndefined();
    expect(optionalMarkdown.parse(value)).toBeUndefined();
  });

  it('is trimmed and otherwise kept as written', () => {
    expect(optionalText.parse(' CO₂ *per* capita\n')).toBe('CO₂ *per* capita');
  });

  it('loses links to the glossary, which lead nowhere outside the site, and keeps the rest', () => {
    const text =
      'Share of [total energy supply](#dod:total-energy-supply) and [GDP](#dod:gdp), from [Ember](https://ember-energy.org).';
    const plain = 'Share of total energy supply and GDP, from [Ember](https://ember-energy.org).';
    expect(optionalText.parse(text)).toBe(plain);
    expect(optionalMarkdown.parse(text)).toBe(plain);
  });

  it.each([
    // The link's text runs from the first bracket that no other closes.
    ['a [b [GDP](#dod:gdp) c', 'a b [GDP c'],
    ['[](#dod:gdp)', '[](#dod:gdp)'],
    ['[][GDP](#dod:gdp)', '[]GDP'],
    ['[a] [GDP](#dod:gdp)', '[a] GDP'],
    ['[GDP](#dod:)', 'GDP'],
    ['[GDP](#dod:gdp and [CPI](#dod:cpi)', 'GDP'],
    ['[GDP](#dod:gdp', '[GDP](#dod:gdp'],
    ['[GDP', '[GDP'],
  ])('reads %j as %j', (text, plain) => {
    expect(optionalText.parse(text)).toBe(plain);
  });

  it('loses exactly what one pattern describes, however brackets and links are mixed', async () => {
    const LINK = /\[([^\]]+)\]\(#dod:[^)]*\)/g;
    const parts = [
      '[',
      ']',
      '(',
      ')',
      '(#dod:',
      '](#dod:',
      '[GDP](#dod:gdp)',
      'a',
      '$1',
      ' ',
      '\n',
    ];
    await fc.assert(
      fc.property(fc.array(fc.constantFrom(...parts), { maxLength: 16 }), (chosen) => {
        const text = chosen.join('');
        expect(optionalText.parse(text)).toBe(text.trim().replace(LINK, '$1') || undefined);
      }),
      { numRuns: 20_000 },
    );
  });

  it.each([[7], [true], [{}]])('refuses %j', (value) => {
    expect(optionalText.safeParse(value).success).toBe(false);
    expect(optionalMarkdown.safeParse(value).success).toBe(false);
  });
});

describe('Markdown', () => {
  it('that came as a list is put back together as bullets', () => {
    expect(optionalMarkdown.parse(['First point.', 'Second point.'])).toBe(
      '- First point.\n- Second point.',
    );
  });

  it('that came as a list loses its glossary links too', () => {
    expect(optionalMarkdown.parse(['See [GDP](#dod:gdp).'])).toBe('- See GDP.');
  });
});

describe('a number', () => {
  it('keeps zero apart from not given', () => {
    expect(optionalNumber.parse(0)).toBe(0);
    expect(optionalNumber.parse(null)).toBeUndefined();
    expect(optionalNumber.parse(undefined)).toBeUndefined();
    expect(optionalNumber.safeParse('7').success).toBe(false);
  });
});

describe('notes on a series', () => {
  it.each([[undefined], [null], [[]]])('reads %j as none', (value) => {
    expect(annotationRecords.parse(value)).toEqual([]);
  });

  it('keep the parts they have, times in either spelling, without glossary links', () => {
    const records = [
      { entities: ['United States'], text: 'A [survey](#dod:survey) changed.', time: 2003 },
      { entities: null, text: 'Provisional', time: '2020-01-21', timeEnd: null },
    ];
    expect(annotationRecords.parse(records)).toEqual([
      { entities: ['United States'], text: 'A survey changed.', time: 2003 },
      { text: 'Provisional', time: '2020-01-21' },
    ]);
  });
});
