/**
 * @fileoverview Tests for joining a chart's columns with the records of their indicators: names,
 * projections, re-sharing, producers, and what the dataset covers.
 * @module tests/services/owid/dataset-description.test
 */

import { describe, expect, it } from 'vitest';
import { readAnnotations } from '@/services/owid/annotations.js';
import type { ColumnSpec } from '@/services/owid/data-table.js';
import { describeDataset } from '@/services/owid/dataset-description.js';
import type { IndicatorRecord, ProducerRecord } from '@/services/owid/indicator-service.js';
import { type Period, readAxisLabel, type TimeKind } from '@/services/owid/periods.js';
import { numberColumn, textColumn } from '../../helpers/build-table.js';

/** What a test says of a record. The rest is what most records have. */
interface RecordFields {
  readonly column?: ColumnSpec;
  readonly entities?: readonly string[];
  readonly isRedistributable?: boolean | undefined;
  readonly kind?: TimeKind;
  readonly producerDescription?: string;
  readonly producers?: readonly ProducerRecord[];
  readonly times?: readonly string[];
}

function record(id: number, name: string, fields: RecordFields = {}): [number, IndicatorRecord] {
  const {
    entities = ['France'],
    isRedistributable = true,
    kind = 'year',
    times = ['2000'],
  } = fields;
  return [
    id,
    {
      column: fields.column ?? numberColumn(name, { indicatorId: id }),
      encoding: { conversionFactor: 1, entityById: new Map(), zeroDay: 0 },
      entities: entities.map((entity) => ({ kind: 'country' as const, name: entity })),
      fetchedAt: 0,
      ...(!('isRedistributable' in fields && fields.isRedistributable === undefined) && {
        isRedistributable,
      }),
      ...(fields.producerDescription && { producerDescription: fields.producerDescription }),
      producers: fields.producers ?? [],
      ref: { id, kind: 'indicator' },
      timeAxis: { kind, periods: times.map((time) => readAxisLabel(time, kind) as Period) },
    },
  ];
}

const column = (indicatorId: number, name: string, details: object = {}) => ({
  column: numberColumn(name, { indicatorId, ...details }),
});
const region = { column: textColumn('owid_region', { indicatorId: 9, role: 'label' }) };

describe('the name of a column', () => {
  it('is that of the metadata when the record agrees', () => {
    const { columns, respelled } = describeDataset([column(1, 'mmr')], new Map([record(1, 'mmr')]));
    expect(columns[0]).toMatchObject({
      column: { name: 'mmr', role: 'observation' },
      isProjection: false,
    });
    expect(respelled).toEqual([]);
  });

  it('gets the ending a chart’s file gives a projection, which only the record knows', () => {
    const projection = numberColumn('pop__projected', { indicatorId: 1, role: 'projection' });
    const { columns, respelled } = describeDataset(
      [column(1, 'pop')],
      new Map([record(1, 'pop', { column: projection })]),
    );
    expect(columns[0]).toMatchObject({
      column: { name: 'pop__projected', role: 'projection' },
      isProjection: true,
    });
    expect(respelled).toEqual([]);
  });

  it('is spelled as the file would, and in doubt, for an indicator without a short name', () => {
    const { columns, respelled } = describeDataset(
      [column(1, 'GDP growth (annual)'), column(2, 'mmr')],
      new Map([record(1, 'indicator_1'), record(2, 'mmr')]),
    );
    expect(columns.map((described) => described.column.name)).toEqual([
      'gdp_growth_(annual)',
      'mmr',
    ]);
    expect(respelled).toEqual(['gdp_growth_(annual)']);
  });

  it('is in doubt without a record only when it is no short name', () => {
    const { respelled } = describeDataset(
      [column(1, 'mmr'), column(2, 'Maternal deaths')],
      new Map(),
    );
    expect(respelled).toEqual(['maternal_deaths']);
  });
});

describe('a column without a record', () => {
  const { columns, columnsWithoutRecord, coverage, producers } = describeDataset(
    [column(1, 'a'), column(2, 'b'), region],
    new Map([record(1, 'a', { producers: [{ producer: 'WHO' }] })]),
  );

  it('is listed, and may be a projection for all that is known', () => {
    expect(columnsWithoutRecord).toEqual(['b']);
    expect(columns[1]).not.toHaveProperty('isProjection');
    expect(columns[0]?.isProjection).toBe(false);
  });

  it('leaves the rest described', () => {
    expect(coverage?.entities).toHaveLength(1);
    expect(producers).toEqual([{ columns: ['a'], producer: 'WHO' }]);
  });

  it('that is a label is not missed, and no record is ever joined to it', () => {
    expect(columns[2]).toMatchObject({ column: { name: 'owid_region', role: 'label' } });
    const joined = describeDataset(
      [column(1, 'a'), region],
      new Map([
        record(1, 'a'),
        record(9, 'owid_region', {
          entities: ['Peru'],
          producerDescription: 'Regions.',
          producers: [{ producer: 'OWID' }],
        }),
      ]),
    );
    expect(joined.coverage?.entities.map(({ name }) => name)).toEqual(['France']);
    expect(joined.producers).toEqual([]);
    expect(joined.columns[1]).not.toHaveProperty('producerDescription');
  });

  it('when no column has one leaves coverage out', () => {
    const none = describeDataset([column(1, 'a'), column(2, 'b')], new Map());
    expect(none.columnsWithoutRecord).toEqual(['a', 'b']);
    expect(none).not.toHaveProperty('coverage');
    expect(none).not.toHaveProperty('isRedistributable');
    expect(none.producers).toEqual([]);
  });
});

describe('re-sharing', () => {
  /** Joins one column for each answer: yes, no, not said, or no record at all. */
  function join(...answers: (boolean | 'no record' | undefined)[]) {
    const names = ['a', 'b', 'c'];
    return describeDataset(
      [...answers.map((_, index) => column(index, `${names[index]}`)), region],
      new Map(
        answers.flatMap((isRedistributable, index) =>
          isRedistributable === 'no record'
            ? []
            : [record(index, `${names[index]}`, { isRedistributable })],
        ),
      ),
    );
  }

  it('is allowed when every value column’s record allows it', () => {
    expect(join(true, true)).toMatchObject({
      isRedistributable: true,
      sharing: { allowed: ['a', 'b'], forbidden: [] },
    });
  });

  it('is forbidden when one record forbids it, whatever is known of the others', () => {
    expect(join(true, false)).toMatchObject({
      isRedistributable: false,
      sharing: { allowed: ['a'], forbidden: ['b'] },
    });
    expect(join('no record', false, undefined).isRedistributable).toBe(false);
  });

  it('is not known when a record is missing or does not say', () => {
    expect(join(true, 'no record')).not.toHaveProperty('isRedistributable');
    const unsaid = join(true, undefined);
    expect(unsaid).not.toHaveProperty('isRedistributable');
    expect(unsaid.sharing).toEqual({ allowed: ['a'], forbidden: [] });
    expect(join()).not.toHaveProperty('isRedistributable');
  });
});

describe('the producers', () => {
  const who: ProducerRecord = {
    accessed: '2024-07-11',
    license: { name: 'CC BY 3.0 IGO', url: 'https://example.org/terms' },
    producer: 'United Nations',
    published: '2024-07-11',
    title: 'World Population Prospects',
  };
  const join = (a: ProducerRecord, b: ProducerRecord) =>
    describeDataset(
      [column(1, 'a'), column(2, 'b')],
      new Map([record(1, 'a', { producers: [a] }), record(2, 'b', { producers: [b] })]),
    ).producers;

  it('of several columns are listed once when their records are the same', () => {
    expect(join(who, { ...who })).toEqual([{ ...who, columns: ['a', 'b'] }]);
  });

  it.each([
    ['date of access', { ...who, accessed: '2026-03-31' }],
    ['licence', { ...who, license: { name: 'CC BY 4.0', url: 'https://example.org/terms' } }],
    ['title', { ...who, title: 'World Population Prospects – Interim Update' }],
  ])('stay apart when only the %s differs', (_, other) => {
    expect(join(who, other)).toEqual([
      { ...who, columns: ['a'] },
      { ...other, columns: ['b'] },
    ]);
  });
});

describe('yearly columns beside finer ones', () => {
  const daily = record(1, 'deaths', { entities: ['Peru'], kind: 'day', times: ['2020-01-05'] });
  const yearly = record(2, 'gdp', { entities: ['France'], times: ['2020'] });

  it('are named, and count for nothing in the coverage', () => {
    const { coverage, yearlyAmongFiner } = describeDataset(
      [column(1, 'deaths'), column(2, 'gdp')],
      new Map([daily, yearly]),
    );
    expect(yearlyAmongFiner).toEqual(['gdp']);
    expect(coverage?.timeAxis.kind).toBe('day');
    expect(coverage?.entities.map(({ name }) => name)).toEqual(['Peru']);
  });

  it('are not worth a word when all are yearly', () => {
    const { yearlyAmongFiner } = describeDataset([column(2, 'gdp')], new Map([yearly]));
    expect(yearlyAmongFiner).toEqual([]);
  });

  it('of a decade are named too', () => {
    const decades = record(2, 'gdp', { kind: 'decade', times: ['1990'] });
    const { yearlyAmongFiner } = describeDataset(
      [column(1, 'deaths'), column(2, 'gdp')],
      new Map([daily, decades]),
    );
    expect(yearlyAmongFiner).toEqual(['gdp']);
  });
});

describe('a note’s times', () => {
  const noted = (time: number | string, timeEnd?: number | string) =>
    column(1, 'a', { annotations: readAnnotations([{ text: 'Break.', time, timeEnd }]) });
  const timing = (documented: ReturnType<typeof noted>, kind?: TimeKind) => {
    const records = kind ? [record(1, 'a', { kind, times: [] })] : [];
    const [described] = describeDataset([documented], new Map(records)).columns;
    const [note] = described?.column.annotations ?? [];
    if (note?.timing.kind !== 'break' && note?.timing.kind !== 'range') return note?.timing;
    return [note.timing.from.label, note.timing.to.label];
  };

  it('are spelled as the data tools spell the dataset’s', () => {
    expect(timing(noted('2020-02-01'), 'month')).toEqual(['2020-02', '2020-02']);
    expect(timing(noted('2020-01-01', '2020-06-30'), 'quarter')).toEqual(['2020-Q1', '2020-Q2']);
    expect(timing(noted(2020), 'day')).toEqual(['2020-01-01', '2020-12-31']);
    expect(timing(noted(2003, 2017), 'year')).toEqual(['2003', '2017']);
  });

  it('stay as written when no record says what the dataset’s are, or when unreadable', () => {
    expect(timing(noted('2020-02-01'))).toEqual(['2020-02-01', '2020-02-01']);
    expect(timing(noted(2010, 2005), 'year')).toEqual({
      from: '2010',
      kind: 'unreadable',
      to: '2005',
    });
  });
});

it('describes an indicator on its own from its record alone', () => {
  const [id, only] = record(7, 'life', {
    producerDescription: 'Our own words.',
    times: ['1950', '2023'],
  });
  const description = describeDataset([only], new Map([[id, only]]));
  expect(description).toMatchObject({
    columns: [
      { column: { name: 'life' }, isProjection: false, producerDescription: 'Our own words.' },
    ],
    columnsWithoutRecord: [],
    isRedistributable: true,
    respelled: [],
  });
  expect(description.coverage?.timeAxis.periods.map(({ label }) => label)).toEqual([
    '1950',
    '2023',
  ]);
});
