/**
 * @fileoverview Tests for notes on breaks in method: reading their times, showing them, and choosing
 * the ones a result needs.
 * @module tests/services/owid/annotations.test
 */

import { describe, expect, it } from 'vitest';
import {
  type AnnotationRecord,
  crossesBreak,
  type EntitySpan,
  mergeAnnotations,
  parseEntityAnnotationsMap,
  readAnnotations,
  scopeAnnotations,
} from '@/services/owid/annotations.js';
import { type Period, parsePeriod, type TimeKind } from '@/services/owid/periods.js';
import { chartColumns } from '../../helpers/owid-fixtures.js';

const at = (label: string): Period => {
  const period = parsePeriod(label);
  if (!period) throw new Error(`${label} should be a period`);
  return period;
};
const span = (entity: string, first: string, last = first): EntitySpan => ({
  entity,
  first: at(first),
  isChange: false,
  last: at(last),
});

/** One column's notes, as a description shows them. */
const shown = (records: readonly AnnotationRecord[], kind?: TimeKind) =>
  mergeAnnotations([{ annotations: readAnnotations(records, kind), name: 'x' }]);

/** The texts kept for a result over the given spans. */
function kept(
  records: readonly AnnotationRecord[],
  spans: readonly EntitySpan[],
  { isChange = false, kind = 'year' as TimeKind } = {},
): string[] {
  const annotations = readAnnotations(records, kind);
  const compared = spans.map((given) => ({ ...given, isChange }));
  return scopeAnnotations([{ annotations, name: 'x' }], compared).map(({ text }) => text);
}

describe('reading and showing', () => {
  it('reads the range on the maternal mortality chart', () => {
    const records = chartColumns('maternal-mortality').get('mmr')?.annotations ?? [];
    expect(shown(records, 'year')).toEqual([
      {
        columns: ['x'],
        entities: ['United States'],
        from: '2003',
        text: 'Values affected by a [change in measurement](https://ourworldindata.org/rise-us-maternal-mortality-rates-measurement).',
        to: '2017',
      },
    ]);
  });

  it('shows a single time as both ends', () => {
    expect(shown([{ entities: ['India'], text: 'Break.', time: 2022 }], 'year')).toEqual([
      { columns: ['x'], entities: ['India'], from: '2022', text: 'Break.', to: '2022' },
    ]);
  });

  it('covers every entity without entities, and every time without a time', () => {
    expect(shown([{ text: 'Always.' }, { entities: [], text: 'Also.' }], 'year')).toEqual([
      { columns: ['x'], text: 'Always.' },
      { columns: ['x'], text: 'Also.' },
    ]);
  });

  it.each([
    ['2022-05-10', 'day', '2022-05-10', '2022-05-10'],
    ['2022-05-10', 'month', '2022-05', '2022-05'],
    ['2022-05-10', 'quarter', '2022-Q2', '2022-Q2'],
    ['2021-01-01', 'week', '2020-W53', '2020-W53'],
    [2020, 'month', '2020-01', '2020-12'],
    [2020, 'day', '2020-01-01', '2020-12-31'],
    ['2022', 'year', '2022', '2022'],
  ] as const)('spells %s the way a %s dataset does', (time, kind, from, to) => {
    expect(shown([{ text: 'Break.', time }], kind)).toMatchObject([{ from, to }]);
  });

  it("keeps the upstream's spelling when the unit isn't known", () => {
    expect(
      shown([
        { text: 'A', time: '2022-05-10' },
        { text: 'B', time: 1985 },
      ]),
    ).toMatchObject([
      { from: '2022-05-10', to: '2022-05-10' },
      { from: '1985', to: '1985' },
    ]);
  });

  it('shows times that make no sense as written', () => {
    const records = [
      { text: 'Reversed.', time: 2017, timeEnd: 2003 },
      { text: 'Unreadable.', time: 'spring 2020' },
      { text: 'No start.', timeEnd: 2003 },
    ];
    expect(shown(records, 'year')).toEqual([
      { columns: ['x'], from: '2017', text: 'Reversed.', to: '2003' },
      { columns: ['x'], from: 'spring 2020', text: 'Unreadable.' },
      { columns: ['x'], text: 'No start.', to: '2003' },
    ]);
  });
});

describe('parseEntityAnnotationsMap', () => {
  it('reads one note for each line and splits at the first colon', () => {
    expect(
      parseEntityAnnotationsMap(
        'Western Offshoots: US, Canada: and others\nChina: Mainland only\n',
      ),
    ).toEqual([
      { entities: ['Western Offshoots'], text: 'US, Canada: and others' },
      { entities: ['China'], text: 'Mainland only' },
    ]);
  });

  it('lets the last line for an entity win and skips lines that say nothing', () => {
    expect(
      parseEntityAnnotationsMap('China: Old\nno separator\nFrance:\n: orphan\nChina: New'),
    ).toEqual([{ entities: ['China'], text: 'New' }]);
    expect(parseEntityAnnotationsMap('')).toEqual([]);
  });

  it('gives a note that covers every time', () => {
    expect(
      kept(parseEntityAnnotationsMap('China: Mainland only'), [span('China', '1820')]),
    ).toEqual(['Mainland only']);
  });
});

describe('mergeAnnotations', () => {
  it('lists a note that several columns carry once, naming each column', () => {
    const annotations = readAnnotations([{ text: 'Shared.', time: 2000 }], 'year');
    const other = readAnnotations([{ text: 'Shared.', time: 2001 }], 'year');
    expect(
      mergeAnnotations([
        { annotations, name: 'a' },
        { annotations: [...annotations, ...annotations], name: 'b' },
        { annotations: other, name: 'c' },
      ]),
    ).toEqual([
      { columns: ['a', 'b'], from: '2000', text: 'Shared.', to: '2000' },
      { columns: ['c'], from: '2001', text: 'Shared.', to: '2001' },
    ]);
  });
});

describe('scoping to a result', () => {
  const range = [{ entities: ['United States'], text: 'Range.', time: 2003, timeEnd: 2017 }];

  it.each([
    ['1990', '2002', []],
    ['1990', '2003', ['Range.']],
    ['2010', '2010', ['Range.']],
    ['2017', '2020', ['Range.']],
    ['2018', '2020', []],
  ])('for values from %s to %s keeps %j of a note on 2003 to 2017', (first, last, expected) => {
    expect(kept(range, [span('United States', first, last)])).toEqual(expected);
  });

  it('needs the entity to be in the result', () => {
    expect(kept(range, [span('France', '2003', '2017')])).toEqual([]);
  });

  it('judges each entity by its own times', () => {
    const records = [{ entities: ['India', 'Spain'], text: 'Break.', time: 2011 }];
    const annotations = readAnnotations(records, 'year');
    const spans = [span('India', '2000', '2010'), span('Spain', '2009', '2012')];
    expect(scopeAnnotations([{ annotations, name: 'x' }], spans)).toEqual([
      { columns: ['x'], entities: ['Spain'], from: '2011', text: 'Break.', to: '2011' },
    ]);
  });

  it('cuts the entity list to the result, on the poverty chart too', () => {
    const [column] = [...chartColumns('poverty').values()];
    const annotations = readAnnotations(column?.annotations ?? [], 'year');
    const spans = [span('Spain', '1980', '1990'), span('India', '1980', '1990')];
    // Its notes on these two in these years: India 1983 and 1987, Spain 1985 and 1990.
    expect(scopeAnnotations([{ annotations, name: 'x' }], spans)).toEqual(
      [
        ['India', '1983'],
        ['Spain', '1985'],
        ['India', '1987'],
        ['Spain', '1990'],
      ].map(([entity, year]) => ({
        columns: ['x'],
        entities: [entity],
        from: year,
        text: 'Break in survey comparability.',
        to: year,
      })),
    );
  });

  it('always keeps a note with no time or with times it cannot read', () => {
    const records = [
      { text: 'Always.' },
      { text: 'Reversed.', time: 2017, timeEnd: 2003 },
      { text: 'Unreadable.', time: 'spring' },
      { entities: ['France'], text: 'Elsewhere.' },
    ];
    expect(kept(records, [span('India', '1850')])).toEqual(['Always.', 'Reversed.', 'Unreadable.']);
  });

  it('keeps nothing for an empty result', () => {
    expect(kept([{ text: 'Always.' }], [])).toEqual([]);
  });

  it('matches a coarse note against finer data', () => {
    const records = [{ text: 'Break.', time: 2020 }];
    expect(kept(records, [span('France', '2020-12-31')], { kind: 'day' })).toEqual(['Break.']);
    expect(kept(records, [span('France', '2021-01-01')], { kind: 'day' })).toEqual([]);
  });
});

describe('scoping to a change', () => {
  const breakAt = (time: number | string) => [{ entities: ['India'], text: 'Break.', time }];
  const change = [span('India', '2011', '2022')];

  it.each([
    [2010, []],
    [2011, []], // both values come after it
    [2012, ['Break.']],
    [2022, ['Break.']], // separates 2022 from what came before
    [2023, []],
  ])('with a break in %s keeps %j between 2011 and 2022', (time, expected) => {
    expect(kept(breakAt(time), change, { isChange: true })).toEqual(expected);
  });

  it('keeps a break at the first time when the result only lists values', () => {
    expect(kept(breakAt(2011), change)).toEqual(['Break.']);
  });

  it('keeps a range that begins at the start', () => {
    const records = [{ entities: ['India'], text: 'Range.', time: 2011, timeEnd: 2012 }];
    expect(kept(records, change, { isChange: true })).toEqual(['Range.']);
  });

  it('keeps a range that ends at the start, which is not a single-time break', () => {
    const records = [{ entities: ['India'], text: 'Range.', time: 2005, timeEnd: 2011 }];
    expect(kept(records, change, { isChange: true })).toEqual(['Range.']);
  });

  it('keeps a break at the only time, where there is no change to separate', () => {
    expect(kept(breakAt(2011), [span('India', '2011')], { isChange: true })).toEqual(['Break.']);
  });

  it('keeps a year-long break on daily data that starts inside that year', () => {
    const spans = [span('India', '2020-03-01', '2021-03-01')];
    expect(kept(breakAt(2020), spans, { isChange: true, kind: 'day' })).toEqual(['Break.']);
  });
});

describe('crossesBreak', () => {
  const crosses = (record: AnnotationRecord, first: string, last: string) =>
    crossesBreak(readAnnotations([record], 'year'), {
      ...span('India', first, last),
      isChange: true,
    });

  it.each([
    ['a break between them', { text: 'x', time: 2012 }, true],
    ['a break at the end', { text: 'x', time: 2020 }, true],
    ['a break at the start', { text: 'x', time: 2010 }, false],
    ['a break after both', { text: 'x', time: 2021 }, false],
    ['a break elsewhere', { entities: ['Chad'], text: 'x', time: 2012 }, false],
    ['a period that holds the end alone', { text: 'x', time: 2015, timeEnd: 2025 }, true],
    ['a period that holds the start alone', { text: 'x', time: 2005, timeEnd: 2015 }, true],
    ['a period that holds both', { text: 'x', time: 2005, timeEnd: 2025 }, false],
    ['a period strictly inside the change', { text: 'x', time: 2012, timeEnd: 2015 }, true],
    ['a period completely before the change', { text: 'x', time: 2005, timeEnd: 2009 }, false],
    ['a period completely after the change', { text: 'x', time: 2021, timeEnd: 2025 }, false],
    ['a note for every time', { text: 'x' }, false],
  ])('with %s, between 2010 and 2020', (_, record, expected) => {
    expect(crosses(record, '2010', '2020')).toBe(expected);
  });

  it('matches a coarse dated range strictly inside a sub-year change', () => {
    const notes = readAnnotations([{ text: 'x', time: 2015, timeEnd: 2017 }], 'month');
    const monthly = (first: string, last: string) =>
      crossesBreak(notes, { ...span('India', first, last), isChange: true });
    expect(monthly('2014-06', '2018-06')).toBe(true);
    expect(monthly('2015-02', '2017-11')).toBe(false);
    expect(monthly('2012-01', '2014-12')).toBe(false);
    expect(monthly('2018-01', '2019-01')).toBe(false);
  });

  it('never for one observation, which has no other side', () => {
    expect(crosses({ text: 'x', time: 2010 }, '2010', '2010')).toBe(false);
  });
});
