/**
 * @fileoverview Tests for the credit line. Citations are the upstream's own text, from chart metadata
 * and indicator records.
 * @module tests/services/owid/credit.test
 */

import { describe, expect, it } from 'vitest';
import { citationFromChart, citationFromIndicator, creditFor } from '@/services/owid/credit.js';
import { chartColumns } from '../../helpers/owid-fixtures.js';

const citationLong = (chart: Parameters<typeof chartColumns>[0], key: string): string => {
  const citation = chartColumns(chart).get(key)?.citationLong;
  if (!citation) throw new Error(`${chart} should cite ${key}`);
  return citation;
};

describe('citationFromChart', () => {
  it('names every producer and stops at the processing clause', () => {
    const long = citationLong('maternal-mortality', 'mmr');
    expect(citationFromChart(long)).toBe(
      'UN MMEIG (2023); WHO Mortality Database (2026); UN, World Population Prospects (2024); Gapminder (2010) – with major processing by Our World in Data',
    );
  });

  it('reads the "processed by" wording', () => {
    const long = citationLong(
      'population-with-un-projections',
      'population__sex_all__age_all__variant_estimates',
    );
    expect(citationFromChart(long)).toBe(
      'UN, World Population Prospects (2024) – processed by Our World in Data',
    );
  });

  it('keeps a citation whole when it has no such clause', () => {
    const long = citationLong('maternal-mortality', 'owid_region');
    expect(citationFromChart(long)).toBe(long);
    expect(long).toMatch(/^Our World in Data\. “World region/);
  });

  it('is not misled by a line break or a later clause', () => {
    expect(
      citationFromChart(
        'A (2020);\nB (2021) – with minor processing by Our World in Data. “X – processed by Our World in Data” [dataset].',
      ),
    ).toBe('A (2020);\nB (2021) – with minor processing by Our World in Data');
  });
});

describe('citationFromIndicator', () => {
  it('uses the ready-made attribution in place of the origins', () => {
    // Indicator 1118466, whose chart opens its citationLong with the same words.
    const text = citationFromIndicator({
      attribution: 'Riley (2005); Zijdeman et al. (2015); HMD (2025); UN WPP (2024)',
      origins: [{ datePublished: '2025-09-25', producer: 'Human Mortality Database' }],
      processingLevel: 'major',
    });
    expect(text).toBe(
      citationFromChart(citationLong('life-expectancy-vs-gdp-per-capita', 'life_expectancy_0')),
    );
    expect(text).toMatch(/^Riley \(2005\); .* – with major processing by Our World in Data$/);
  });

  it('builds the same line from origins as the chart of indicator 1325528 carries', () => {
    const text = citationFromIndicator({
      origins: [
        { attribution: 'UN MMEIG (2023)', producer: 'UN MMEIG (WHO, UNICEF, UNFPA)' },
        { datePublished: '2026-02-23', producer: 'WHO Mortality Database' },
        { attribution: 'UN, World Population Prospects (2024)', producer: 'United Nations' },
        { attribution: 'UN, World Population Prospects (2024)', producer: 'United Nations' },
        { datePublished: '2010', producer: 'Gapminder' },
      ],
      processingLevel: 'major',
    });
    expect(text).toBe(citationFromChart(citationLong('maternal-mortality', 'mmr')));
  });

  it.each([
    ['major', 'A – with major processing by Our World in Data'],
    ['minor', 'A – with minor processing by Our World in Data'],
    [undefined, 'A – processed by Our World in Data'],
    ['', 'A – processed by Our World in Data'],
  ])('words the processing level %s', (processingLevel, text) => {
    expect(citationFromIndicator({ processingLevel, sourceName: 'A' })).toBe(text);
  });

  it('puts an older source name ahead of the origins', () => {
    expect(
      citationFromIndicator({
        origins: [{ datePublished: '2020-01-01', producer: 'B' }, { producer: 'C' }],
        sourceName: 'A',
      }),
    ).toBe('A; B (2020); C – processed by Our World in Data');
  });

  it('stands Our World in Data alone when it is the only name', () => {
    expect(
      citationFromIndicator({
        origins: [{ producer: 'Our World in Data' }],
        processingLevel: 'major',
      }),
    ).toBe('Our World in Data');
  });

  it('is absent when the record names no producer', () => {
    expect(citationFromIndicator({})).toBeUndefined();
    expect(
      citationFromIndicator({ attribution: '', origins: [{}], sourceName: '' }),
    ).toBeUndefined();
  });
});

describe('creditFor', () => {
  it('merges columns that carry the same wording and leaves out one that has none', () => {
    const url = 'https://ourworldindata.org/grapher/x';
    expect(
      creditFor(url, [
        { citation: 'A', name: 'one' },
        { citation: 'B', name: 'two' },
        { citation: 'A', name: 'three' },
        { name: 'one__original_year' },
      ]),
    ).toEqual({
      citations: [
        { columns: ['one', 'three'], text: 'A' },
        { columns: ['two'], text: 'B' },
      ],
      license: 'CC BY 4.0',
      publisher: 'Our World in Data',
      url,
    });
  });
});
