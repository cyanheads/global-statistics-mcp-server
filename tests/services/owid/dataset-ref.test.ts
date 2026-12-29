/**
 * @fileoverview Tests for the `dataset` string: every spelling a caller may paste, and the canonical
 * form each one comes back as.
 * @module tests/services/owid/dataset-ref.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type DatasetRefResult,
  datasetUrl,
  formatDatasetRef,
  parseDatasetRef,
} from '@/services/owid/dataset-ref.js';

type Parsed = Extract<DatasetRefResult, { ok: true }>;

function parsed(input: string): Parsed {
  const result = parseDatasetRef(input);
  if (!result.ok) throw new Error(`${input}: ${JSON.stringify(result.problem)}`);
  return result;
}

const canonical = (input: string): string => formatDatasetRef(parsed(input).ref);
const problem = (input: string) => {
  const result = parseDatasetRef(input);
  return result.ok ? undefined : result.problem;
};

const SOLAR = 'electricity-mix?frequency=annual&metric=share_of_generation&source=solar';

describe('chart spellings', () => {
  it.each([
    'life-expectancy',
    ' life-expectancy ',
    'Life-Expectancy',
    'grapher/life-expectancy',
    '/grapher/life-expectancy',
    'https://ourworldindata.org/grapher/life-expectancy',
    'http://ourworldindata.org/grapher/life-expectancy/',
    'https://www.ourworldindata.org/grapher/life-expectancy',
    'ourworldindata.org/grapher/life-expectancy',
    'https://ourworldindata.org/grapher/LIFE-EXPECTANCY',
    'https://ourworldindata.org/grapher/life-expectancy.csv',
    'https://ourworldindata.org/grapher/life-expectancy.metadata.json',
    'https://ourworldindata.org/grapher/life-expectancy.config.json?v=1',
    'https://ourworldindata.org/grapher/life-expectancy.png#chart',
    'life-expectancy.csv',
  ])('reads %j', (input) => {
    expect(canonical(input)).toBe('life-expectancy');
  });

  it.each([
    SOLAR,
    'electricity-mix?source=solar&metric=share_of_generation&frequency=annual',
    `https://ourworldindata.org/grapher/${SOLAR}`,
    'https://ourworldindata.org/grapher/electricity-mix.csv?source=solar&useColumnShortNames=true&metric=share_of_generation&frequency=annual',
    'electricity-mix?source=solar&source=solar&metric=share_of_generation&frequency=annual',
  ])('sorts the view of %s', (input) => {
    expect(canonical(input)).toBe(SOLAR);
  });

  it('reads the slug and view off a redirect the upstream sends', () => {
    // The location header of /grapher/share-electricity-solar.metadata.json?metric=generation.
    const location =
      '/grapher/electricity-mix.metadata.json?frequency=annual&metric=generation&source=solar&useColumnShortNames=true';
    const finalUrl = new URL(location, 'https://ourworldindata.org');
    expect(canonical(finalUrl.href)).toBe(
      'electricity-mix?frequency=annual&metric=generation&source=solar',
    );
  });

  it('exposes the view as dimension to choice', () => {
    expect(parsed(SOLAR).ref).toEqual({
      kind: 'chart',
      slug: 'electricity-mix',
      view: new Map([
        ['frequency', 'annual'],
        ['metric', 'share_of_generation'],
        ['source', 'solar'],
      ]),
    });
  });

  it('keeps choices whose text needs encoding', () => {
    const { ref } = parsed('poverty?poverty_line=%243+a+day&table=a%26b');
    expect(ref.kind === 'chart' && [...ref.view]).toEqual([
      ['poverty_line', '$3 a day'],
      ['table', 'a&b'],
    ]);
    expect(formatDatasetRef(ref)).toBe('poverty?poverty_line=%243+a+day&table=a%26b');
  });

  it('counts a parameter with a blank value as unset', () => {
    expect(canonical('electricity-mix?source=&metric=generation')).toBe(
      'electricity-mix?metric=generation',
    );
  });
});

describe('display parameters', () => {
  it.each([
    ...['tab=map', 'focus=France', 'region=Europe', 'stackMode=relative', 'mapSelect=~FRA'],
    ...['csvType=filtered', 'useColumnShortNames=true', 'overlay=sources', 'facet=entity'],
    ...['zoomToSelection=true', 'xScale=log', 'yScale=log', 'endpointsOnly=1', 'tableFilter=x'],
    ...['uniformYAxis=0', 'showNoDataArea=0', 'globe=1', 'globeRotation=1%2C2', 'globeZoom=2'],
    ...['tableSearch=x', 'nocache', 'v=1', 'utm_source=newsletter', 'utm_campaign=x'],
    ...['imType=social-media-square', 'imWidth=1200'],
    ...['showSelectionOnlyInTable=1', 'peerCountries=auto', 'peerCount=3', 'hideControls=true'],
  ])('drops %s without a word', (parameter) => {
    expect(parsed(`https://ourworldindata.org/grapher/life-expectancy?${parameter}`)).toEqual({
      dropped: [],
      ok: true,
      ref: { kind: 'chart', slug: 'life-expectancy', view: new Map() },
    });
  });

  it.each([
    ['country=~FRA', ['country']],
    ['time=2000..latest', ['time']],
    ['year=2020', ['time']],
    ['time=2000&country=FRA~DEU&year=2001', ['time', 'country']],
  ])('drops %s and says which selection went', (query, dropped) => {
    const result = parsed(`https://ourworldindata.org/grapher/life-expectancy?tab=chart&${query}`);
    expect(result.dropped).toEqual(dropped);
    expect(formatDatasetRef(result.ref)).toBe('life-expectancy');
  });

  it.each(['country=', 'time=', 'year='])(
    'says nothing of a blank %s, which selects nothing',
    (query) => {
      const { dropped } = parsed(`https://ourworldindata.org/grapher/life-expectancy?${query}`);
      expect(dropped).toEqual([]);
    },
  );

  it('keeps an unknown parameter, for the view check to judge', () => {
    expect(canonical('life-expectancy?variant=x&bogus=1')).toBe(
      'life-expectancy?bogus=1&variant=x',
    );
  });
});

describe('indicator spellings', () => {
  it.each([
    'indicator:1118466',
    'Indicator: 1118466',
    '1118466',
    'https://api.ourworldindata.org/v1/indicators/1118466',
    'https://api.ourworldindata.org/v1/indicators/1118466.metadata.json',
    'https://api.ourworldindata.org/v1/indicators/1118466.data.json',
    'api.ourworldindata.org/v1/indicators/1118466.data.json',
  ])('reads %j', (input) => {
    expect(parsed(input).ref).toEqual({ id: 1_118_466, kind: 'indicator' });
    expect(canonical(input)).toBe('indicator:1118466');
  });

  it.each(['indicator:', 'indicator:abc', 'indicator:-5', 'indicator:0', '0', '9999999999999999'])(
    'rejects %j',
    (input) => {
      expect(problem(input)?.kind).toBe('invalid_indicator_id');
    },
  );
});

describe('the endings of a file name', () => {
  /** What is taken off a name: every part from its end that begins with a letter and has no digit. */
  const ENDINGS = /(\.[a-z][a-z-]*)+$/i;
  const names = fc
    .array(fc.constantFrom('a', 'B', '1', '-', '_', '.', '.csv', '.metadata.json'), {
      maxLength: 14,
    })
    .map((parts) => `x${parts.join('')}`);

  it('are taken off a chart’s, and nothing else is', async () => {
    await fc.assert(
      fc.property(names, (name) => {
        const slug = name.replace(ENDINGS, '').toLowerCase();
        expect(parseDatasetRef(name)).toEqual(
          /^[a-z0-9_-]+$/.test(slug)
            ? { dropped: [], ok: true, ref: { kind: 'chart', slug, view: new Map() } }
            : { ok: false, problem: { kind: 'invalid_slug', text: name } },
        );
      }),
      { numRuns: 5000 },
    );
  });

  it('are taken off an indicator’s, and nothing else is', async () => {
    await fc.assert(
      fc.property(names, (name) => {
        expect(problem(`https://api.ourworldindata.org/v1/indicators/${name}`)).toEqual({
          kind: 'invalid_indicator_id',
          text: name.replace(ENDINGS, ''),
        });
      }),
      { numRuns: 5000 },
    );
  });
});

describe('what is not a dataset', () => {
  it.each([
    ['', { kind: 'empty' }],
    ['   ', { kind: 'empty' }],
    ['https://example.com/grapher/life-expectancy', { host: 'example.com', kind: 'other_host' }],
    [
      'https://ourworldindata.org.example.com/grapher/life-expectancy',
      { host: 'ourworldindata.org.example.com', kind: 'other_host' },
    ],
    ['https://ourworldindata.org/explorers/energy', { kind: 'explorer_link' }],
    ['explorers/energy', { kind: 'explorer_link' }],
    [
      'https://ourworldindata.org/life-expectancy',
      { kind: 'other_page', path: '/life-expectancy' },
    ],
    ['https://ourworldindata.org/grapher', { kind: 'other_page', path: '/grapher' }],
    [
      'https://ourworldindata.org/grapher/life-expectancy/map',
      { kind: 'other_page', path: '/grapher/life-expectancy/map' },
    ],
    ['https://api.ourworldindata.org/v1/charts/5', { kind: 'other_page', path: '/v1/charts/5' }],
    ['life expectancy in France', { kind: 'invalid_slug', text: 'life expectancy in France' }],
    ['../etc/passwd', { kind: 'invalid_slug', text: '../etc/passwd' }],
    // The upstream answers 500 to a very long one, as if a retry could help.
    ['z'.repeat(256), { kind: 'invalid_slug', text: 'z'.repeat(256) }],
  ])('explains %j', (input, expected) => {
    expect(problem(input)).toEqual(expected);
  });

  it('rejects one dimension with two choices and names both', () => {
    expect(problem('electricity-mix?source=solar&source=wind')).toEqual({
      choices: ['solar', 'wind'],
      dimension: 'source',
      kind: 'repeated_dimension',
    });
  });
});

describe('datasetUrl', () => {
  it('links a chart to the view it serves and an indicator to its record', () => {
    expect(datasetUrl(parsed('life-expectancy').ref)).toBe(
      'https://ourworldindata.org/grapher/life-expectancy',
    );
    expect(datasetUrl(parsed(SOLAR).ref)).toBe(`https://ourworldindata.org/grapher/${SOLAR}`);
    expect(datasetUrl(parsed('1118466').ref)).toBe(
      'https://api.ourworldindata.org/v1/indicators/1118466.metadata.json',
    );
  });
});

describe('the canonical string', () => {
  const slugs = fc.stringMatching(/^[a-z][a-z0-9_-]{0,30}$/);
  /** Dimension names that can't be mistaken for a display parameter. */
  const dimensions = fc.stringMatching(/^dim_[A-Za-z0-9_ &=%.]{0,12}$/);
  const choices = fc.string({ minLength: 1, maxLength: 20, unit: 'grapheme' });
  const views = fc.dictionary(dimensions, choices, { maxKeys: 5 });

  it('parses back to the same reference, and a link to it does too', async () => {
    await fc.assert(
      fc.property(slugs, views, (slug, view) => {
        const ref = {
          kind: 'chart' as const,
          slug,
          view: new Map(Object.entries(view).sort(([a], [b]) => (a < b ? -1 : 1))),
        };
        const text = formatDatasetRef(ref);
        expect(canonical(text)).toBe(text);
        expect(parsed(text)).toEqual({ dropped: [], ok: true, ref });
        expect(parsed(datasetUrl(ref)).ref).toEqual(ref);
      }),
    );
  });

  it('is the same whatever order the view was written in', async () => {
    await fc.assert(
      fc.property(slugs, views, (slug, view) => {
        const reversed = new URLSearchParams(Object.entries(view).reverse());
        const forward = new URLSearchParams(Object.entries(view));
        expect(canonical(`${slug}?${reversed}`)).toBe(canonical(`${slug}?${forward}`));
      }),
    );
  });

  it('parses back for every indicator ID', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 999_999_999_999_999 }), (id) => {
        expect(parsed(`indicator:${id}`).ref).toEqual({ id, kind: 'indicator' });
        expect(canonical(String(id))).toBe(`indicator:${id}`);
      }),
    );
  });

  it('never throws, whatever the text', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (text) => {
        expect(typeof parseDatasetRef(text).ok).toBe('boolean');
      }),
    );
  });
});
