/**
 * @fileoverview Tests for ranking: who is ranked, which time is picked, ranks and ties, who is left
 * without one, and values a chart pins to one time. Tables are small enough to rank by eye.
 * @module tests/services/owid/ranking.test
 */

import { describe, expect, it } from 'vitest';
import { measureChanges } from '@/services/owid/change.js';
import type { NumberColumn } from '@/services/owid/data-table.js';
import type { TimeKind } from '@/services/owid/periods.js';
import {
  atOwnTimes,
  chooseGroup,
  chooseTime,
  findOutsiders,
  type GroupName,
  hasAnyValue,
  measureStanding,
  nearestTimes,
  type RankedColumn,
  type RankingGroup,
  type RankingRequest,
  rankEntities,
  readAskedTime,
  type Standing,
  whyUnranked,
} from '@/services/owid/ranking.js';
import { lookUpPlace, type Region } from '@/services/owid/regions.js';
import {
  buildTable,
  type LiteralRow,
  numberColumn,
  textColumn,
} from '../../helpers/build-table.js';
import { tableRows } from '../../helpers/table-rows.js';

/** A table of one column, `x`, ready to rank. */
function rankable(rows: readonly LiteralRow[], kind: TimeKind = 'year', details = {}) {
  const table = buildTable([numberColumn('x', details)], rows, kind);
  return { column: table.columns[0] as NumberColumn, table };
}

/** One row for each entity that is only there to be counted. */
const present = (...names: string[]): LiteralRow[] => names.map((name) => [name, '2020', 1]);

const region = (name: string): Region => {
  const found = lookUpPlace(name);
  if (!found) throw new Error(`There is no region ${name}`);
  return found;
};

const namesOf = ({ table }: RankedColumn, indexes: Iterable<number>) =>
  [...indexes].map((index) => table.entities[index]?.name);

const indexOf = ({ table }: RankedColumn, name: string): number =>
  table.entities.findIndex((entity) => entity.name === name);

interface Ask {
  readonly before?: string;
  readonly group?: GroupName;
  readonly maxAgeYears?: number;
  readonly time?: string;
  readonly within?: string;
}

function groupFor({ table }: RankedColumn, { group = 'countries', within }: Ask): RankingGroup {
  return chooseGroup(table, group, within === undefined ? undefined : region(within));
}

function read(input: string, { table }: RankedColumn) {
  const result = readAskedTime(input, table.timeAxis);
  if (!result.ok) throw new Error(result.problem.kind);
  return result.asked;
}

/** The time picked, without the indexes and day numbers that only the module uses. */
function pick(ranked: RankedColumn, ask: Ask = {}) {
  const { before, maxAgeYears = 0, time } = ask;
  const picked = chooseTime(ranked, groupFor(ranked, ask), {
    asked: time === undefined ? undefined : read(time, ranked),
    before: before === undefined ? undefined : read(before, ranked),
    maxAgeYears,
  });
  return picked && { coverage: picked.coverage, label: picked.label };
}

interface Question extends Ask {
  readonly changeFrom?: string;
  readonly order?: RankingRequest['order'];
  readonly rankBy?: RankingRequest['rankBy'];
}

function requestFor(ranked: RankedColumn, question: Question): RankingRequest {
  const { changeFrom, maxAgeYears = 0, order = 'highest', rankBy = 'value', time } = question;
  const group = groupFor(ranked, question);
  const at = (input: string | undefined) =>
    input === undefined
      ? undefined
      : chooseTime(ranked, group, { asked: read(input, ranked), maxAgeYears });
  return { changeFrom: at(changeFrom), group, order, rankBy, time: at(time) };
}

/** A ranking as `rank name`, with the names of those left out. */
function rank(ranked: RankedColumn, question: Question) {
  const result = rankEntities(ranked, requestFor(ranked, question));
  const list = (standings: readonly Standing[] | undefined) =>
    standings &&
    namesOf(
      ranked,
      standings.map(({ entity }) => entity),
    );
  return {
    eligible: result.eligibleCount,
    ranked: result.ranked.map((one) => `${one.rank} ${namesOf(ranked, [one.entity])}`),
    withoutChange: list(result.withoutChange),
    withoutValue: list(result.withoutValue),
  };
}

describe('chooseGroup', () => {
  const mixed = rankable(present('Peru', 'World', 'Chad', 'Scotland', 'Africa', 'USSR'));

  it('takes countries, former states included, and leaves the rest out', () => {
    const group = groupFor(mixed, {});
    expect(group.name).toBe('countries');
    expect(namesOf(mixed, group.entities)).toEqual(['Chad', 'Peru', 'USSR']);
    expect(namesOf(mixed, group.formerStates)).toEqual(['USSR']);
    expect(group).not.toHaveProperty('changedBecause');
    expect(group).not.toHaveProperty('within');
  });

  it('knows which of today’s countries the dataset never mentions, by name', () => {
    const absent = groupFor(mixed, {}).notInDataset?.map(({ name }) => name) ?? [];
    // There are 248, and two of them are here.
    expect(absent).toHaveLength(246);
    expect(absent).toEqual(expect.arrayContaining(['Gabon', 'Kosovo', 'Aruba']));
    for (const name of ['Chad', 'Peru', 'USSR', 'Yugoslavia', 'Africa', 'Somaliland']) {
      expect(absent).not.toContain(name);
    }
    // By code, Switzerland (CHE) would come before Chile (CHL).
    expect(absent.indexOf('Chile')).toBeLessThan(absent.indexOf('Switzerland'));
    expect(absent).toEqual([...absent].sort());
  });

  it('takes aggregates, of which none can be missing', () => {
    const group = groupFor(mixed, { group: 'aggregates' });
    expect(group.name).toBe('aggregates');
    expect(namesOf(mixed, group.entities)).toEqual(['Africa', 'World']);
    expect(group).not.toHaveProperty('notInDataset');
  });

  it('takes a group that the regions table lacks as an aggregate too', () => {
    const grouped = rankable(
      present('Peru', 'World', 'Sub-Saharan Africa (SDG)', 'OECD average', 'Rest of World'),
    );
    const group = groupFor(grouped, { group: 'aggregates' });
    expect(namesOf(grouped, group.entities)).toEqual([
      'OECD average',
      'Sub-Saharan Africa (SDG)',
      'World',
    ]);
  });

  it('takes everything when asked to, and still knows the countries that are absent', () => {
    const group = groupFor(mixed, { group: 'all' });
    expect(group).toMatchObject({ name: 'all' });
    expect(group.entities).toHaveLength(6);
    expect(group.notInDataset).toHaveLength(246);
    expect(group).not.toHaveProperty('changedBecause');
  });

  it('knows the former states in whatever is ranked, and there are none among aggregates', () => {
    const formerIn = (ask: Ask) => namesOf(mixed, groupFor(mixed, ask).formerStates);
    expect(formerIn({ group: 'all' })).toEqual(['USSR']);
    expect(formerIn({ group: 'aggregates' })).toEqual([]);
    expect(formerIn({ within: 'Europe' })).toEqual(['USSR']);
    expect(formerIn({ within: 'Africa' })).toEqual([]);
  });

  describe('for a dataset that is not about countries', () => {
    const models = rankable(present('GPT-4', 'Claude', 'World'));
    const states = rankable(present('Georgia', 'Texas', 'Utah'));

    it('takes everything in one without countries', () => {
      const group = groupFor(models, {});
      expect(group).toMatchObject({ changedBecause: 'no_countries', name: 'all' });
      expect(group.entities).toHaveLength(3);
      expect(group).not.toHaveProperty('notInDataset');
    });

    it('takes everything in one of regions alone', () => {
      const regions = rankable(present('World', 'Africa'));
      const group = groupFor(regions, {});
      expect(group).toMatchObject({ changedBecause: 'no_countries', name: 'all' });
      expect(namesOf(regions, group.entities)).toEqual(['Africa', 'World']);
      expect(group).not.toHaveProperty('notInDataset');
    });

    it('takes everything in one with fewer countries than other places', () => {
      const group = groupFor(states, {});
      expect(group).toMatchObject({ changedBecause: 'few_countries', name: 'all' });
      expect(namesOf(states, group.entities)).toEqual(['Georgia', 'Texas', 'Utah']);
      expect(group).not.toHaveProperty('notInDataset');
    });

    it('has nothing to explain when everything was asked for', () => {
      expect(groupFor(states, { group: 'all' })).not.toHaveProperty('changedBecause');
      expect(groupFor(states, { group: 'all' })).not.toHaveProperty('notInDataset');
    });

    it('is not one with as many countries as other places', () => {
      const even = rankable(present('Chad', 'Peru', 'Texas', 'Utah'));
      const group = groupFor(even, {});
      expect(group.name).toBe('countries');
      expect(namesOf(even, group.entities)).toEqual(['Chad', 'Peru']);
    });

    it('takes everything in one of regions beside the three countries they leave out', () => {
      const plastics = rankable(
        present(
          ...['Americas (excl. USA)', 'Asia (excl. China and India)', 'China', 'Europe', 'India'],
          ...['Middle East & North Africa', 'Oceania', 'Sub-Saharan Africa'],
          ...['United States', 'World'],
        ),
      );
      const group = groupFor(plastics, {});
      expect(group).toMatchObject({ changedBecause: 'few_countries', name: 'all' });
      expect(group.entities).toHaveLength(10);
      expect(group).not.toHaveProperty('notInDataset');
    });

    it('doesn’t count aggregates against the countries', () => {
      const regional = rankable(present('Chad', 'World', 'Africa', 'Asia'));
      expect(groupFor(regional, {}).name).toBe('countries');
    });

    it('is still ranked by the countries of a region when one is given', () => {
      const group = groupFor(states, { within: 'Asia' });
      expect(namesOf(states, group.entities)).toEqual(['Georgia']);
      expect(group.name).toBe('countries');
      expect(group).not.toHaveProperty('changedBecause');
    });
  });

  describe('within a region', () => {
    // Its three members are Bolivia, Ecuador and Peru.
    const ANDES = 'Andean Latin America (IHME GBD)';

    it('takes its countries, and knows the ones that are absent', () => {
      const group = groupFor(mixed, { within: ANDES });
      expect(namesOf(mixed, group.entities)).toEqual(['Peru']);
      expect(group.notInDataset?.map(({ name }) => name)).toEqual(['Bolivia', 'Ecuador']);
      expect(group.within).toMatchObject({ memberCount: 3, region: { code: 'IHME_ALA' } });
      expect(group).not.toHaveProperty('changedBecause');
    });

    it.each(['aggregates', 'all'] as const)('takes them in place of %s', (wanted) => {
      const group = groupFor(mixed, { group: wanted, within: ANDES });
      expect(group).toMatchObject({ changedBecause: 'within', name: 'countries' });
      expect(namesOf(mixed, group.entities)).toEqual(['Peru']);
    });

    it('takes former states, but neither counts nor misses them', () => {
      // Northern Africa (FAO) lists seven countries of today and Sudan as it was before 2011.
      const north = 'Northern Africa (FAO)';
      const sudans = rankable(present('Sudan', 'Sudan (former)', 'Chad'));
      const group = groupFor(sudans, { within: north });
      expect(namesOf(sudans, group.entities)).toEqual(['Sudan', 'Sudan (former)']);
      expect(namesOf(sudans, group.formerStates)).toEqual(['Sudan (former)']);
      expect(group.within?.memberCount).toBe(7);
      const absent = groupFor(rankable(present('Sudan')), { within: north }).notInDataset;
      expect(absent?.map(({ name }) => name)).toEqual([
        ...['Algeria', 'Egypt', 'Libya', 'Morocco', 'Tunisia', 'Western Sahara'],
      ]);
    });

    it('opens the regions inside it', () => {
      // World lists six continents. High-income countries lists the Channel Islands.
      const nested = rankable(present('Peru', 'Chad', 'Jersey', 'Guernsey', 'Africa', 'Texas'));
      expect(namesOf(nested, groupFor(nested, { within: 'World' }).entities)).toEqual([
        ...['Chad', 'Guernsey', 'Jersey', 'Peru'],
      ]);
      const rich = groupFor(nested, { within: 'High-income countries' });
      expect(namesOf(nested, rich.entities)).toEqual(['Guernsey', 'Jersey']);
    });

    it('leaves out a member that is not a country', () => {
      const horn = rankable(present('Somalia', 'Somaliland'));
      expect(namesOf(horn, groupFor(horn, { within: 'Africa' }).entities)).toEqual(['Somalia']);
    });
  });
});

describe('readAskedTime', () => {
  const daily = rankable(
    [
      ['Chad', '2019-12-31', 1],
      ['Chad', '2020-01-09', 2],
      ['Chad', '2020-06-01', 3],
      ['Chad', '2021-02-13', 4],
    ],
    'day',
  );

  it('takes a time of the dataset’s own kind as exact', () => {
    expect(read('2020-01-09', daily)).toMatchObject({
      isExact: true,
      label: '2020-01-09',
      range: { end: 2, start: 1 },
    });
    // There is no such day in the data, and the range between its neighbors is empty.
    expect(read('2020-02-01', daily)).toMatchObject({ isExact: true, range: { end: 2, start: 2 } });
  });

  it('takes a coarser one as the period it covers', () => {
    expect(read('2020', daily)).toMatchObject({
      isExact: false,
      label: '2020',
      range: { end: 3, start: 1 },
    });
  });

  it('writes an exact one as the dataset does', () => {
    const yearly = rankable([['Chad', '800', 1]]);
    expect(read('0800', yearly)).toMatchObject({ isExact: true, label: '800' });
  });

  it('takes any year as exact among decades, though 1995 names none', () => {
    const decades = rankable(
      [
        ['Chad', '1990', 1],
        ['Chad', '2000', 2],
      ],
      'decade',
    );
    expect(read('1990', decades)).toMatchObject({ isExact: true, range: { end: 1, start: 0 } });
    expect(read('1995', decades)).toMatchObject({
      isExact: true,
      label: '1995',
      range: { end: 1, start: 1 },
    });
  });

  it.each([
    ['2020-02-30', 'day', 'impossible_date'],
    ['2020-03', 'year', 'finer_than_dataset'],
    ['last year', 'year', 'malformed'],
  ] as const)('refuses %s in data by %s', (input, kind, problem) => {
    const { timeAxis } = rankable([], kind).table;
    expect(readAskedTime(input, timeAxis)).toMatchObject({ ok: false, problem: { kind: problem } });
  });
});

describe('chooseTime', () => {
  /** Values for 2019 in all four, for 2020 in two, and for 2021 in one. */
  const thinning = rankable([
    ['Chad', '2019', 1],
    ['Chad', '2020', 1],
    ['Fiji', '2019', 1],
    ['Fiji', '2020', 1],
    ['Mali', '2019', 1],
    ['Peru', '2019', 1],
    ['Peru', '2021', 1],
  ]);

  it('takes the latest time that exactly half of the countries have a value at', () => {
    expect(pick(thinning)).toEqual({
      coverage: { count: 2, isHalf: true, newer: { count: 1, label: '2021' }, of: 4 },
      label: '2020',
    });
  });

  it('passes over one that just under half have', () => {
    const { table } = thinning;
    const five = rankable([...(tableRows(table) as unknown as LiteralRow[]), ['Togo', '2019', 1]]);
    expect(pick(five)).toEqual({
      coverage: { count: 5, isHalf: true, newer: { count: 1, label: '2021' }, of: 5 },
      label: '2019',
    });
  });

  it('has nothing newer to mention when the last time is well covered', () => {
    const steady = rankable(present('Chad', 'Peru'));
    expect(pick(steady)).toEqual({ coverage: { count: 2, isHalf: true, of: 2 }, label: '2020' });
  });

  it('takes the best covered when none reaches half, the latest of equals', () => {
    const scattered = rankable([
      ['Chad', '2015', 1],
      ['Cuba', '2016', 1],
      ['Fiji', '2016', 1],
      ['Mali', '2018', 1],
      ['Peru', '2018', 1],
      ['Togo', '2020', 1],
    ]);
    expect(pick(scattered)).toEqual({
      coverage: { count: 2, isHalf: false, newer: { count: 1, label: '2020' }, of: 6 },
      label: '2018',
    });
  });

  it('counts only countries that ever have a value, whoever else has one', () => {
    const ranked = rankable([
      ['Chad', '2020', 1],
      ['Fiji', '2020', null],
      ['Mali', '2020', null],
      ['Peru', '2020', null],
      ['World', '2021', 1],
      ['Texas', '2021', 1],
    ]);
    expect(pick(ranked)).toEqual({ coverage: { count: 1, isHalf: true, of: 1 }, label: '2020' });
  });

  it('counts the group that is ranked', () => {
    const ranked = rankable([
      ['Chad', '2020', 1],
      ['Peru', '2020', 1],
      ['Bolivia', '2018', 1],
      ['World', '2019', 1],
    ]);
    expect(pick(ranked)?.label).toBe('2020');
    expect(pick(ranked, { group: 'aggregates' })?.label).toBe('2019');
    expect(pick(ranked, { within: 'Andean Latin America (IHME GBD)' })).toEqual({
      coverage: { count: 1, isHalf: true, of: 2 },
      label: '2020',
    });
  });

  it('does not count former states', () => {
    const ranked = rankable([
      ['USSR', '1980', 1],
      ['Yugoslavia', '1980', 1],
      ['Czechoslovakia', '1980', 1],
      ['Chad', '1980', 1],
      ['Chad', '2020', 1],
      ['Peru', '2020', 1],
      ['Mali', '2021', 1],
    ]);
    expect(pick(ranked)).toEqual({
      coverage: { count: 2, isHalf: true, newer: { count: 1, label: '2021' }, of: 3 },
      label: '2020',
    });
  });

  it('counts them when there is nothing else to go by', () => {
    const past = rankable([
      ['USSR', '1980', 1],
      ['USSR', '1990', 1],
      ['Yugoslavia', '1980', 1],
    ]);
    expect(pick(past)).toEqual({ coverage: { count: 1, isHalf: true, of: 2 }, label: '1990' });
  });

  it('finds none when nothing in the group ever has a value', () => {
    const empty = rankable([
      ['Chad', '2020', null],
      ['World', '2020', 1],
    ]);
    expect(pick(empty)).toBeUndefined();
    // A time the caller names stands all the same.
    expect(pick(empty, { time: '2020' })).toEqual({ coverage: undefined, label: '2020' });
  });

  describe('when a time is given', () => {
    it('uses it, however few have a value then', () => {
      expect(pick(thinning, { time: '2021' })).toEqual({ coverage: undefined, label: '2021' });
      expect(pick(thinning, { time: '1950' })).toEqual({ coverage: undefined, label: '1950' });
    });

    const daily = rankable(
      [
        ['Chad', '2020-03-01', 1],
        ['Chad', '2020-06-01', 1],
        ['Chad', '2021-01-01', 1],
        ['Peru', '2020-03-01', 1],
        ['Peru', '2021-01-01', 1],
        ['Fiji', '2020-03-01', 1],
        ['Fiji', '2021-01-01', 1],
        ['World', '2019-07-01', 1],
      ],
      'day',
    );

    it('applies the same rule inside a coarser one', () => {
      expect(pick(daily, { time: '2020' })).toEqual({
        coverage: { count: 3, isHalf: true, newer: { count: 1, label: '2020-06-01' }, of: 3 },
        label: '2020-03-01',
      });
      expect(pick(daily, { time: '2020-Q2' })).toEqual({
        coverage: { count: 1, isHalf: false, of: 3 },
        label: '2020-06-01',
      });
    });

    it('keeps a coarser one with no value of the group in it as it was written', () => {
      expect(pick(daily, { time: '2019' })).toEqual({ coverage: undefined, label: '2019' });
      expect(pick(daily, { time: '2022-W01' })).toEqual({ coverage: undefined, label: '2022-W01' });
    });

    it('looks for the start of a change only before its end', () => {
      expect(pick(daily, { before: '2020-06-01', time: '2020' })).toEqual({
        coverage: { count: 3, isHalf: true, of: 3 },
        label: '2020-03-01',
      });
      expect(pick(daily, { before: '2020-03-01', time: '2020' })).toEqual({
        coverage: undefined,
        label: '2020',
      });
    });
  });

  describe('for the start of a change since a year', () => {
    const months = (...rows: [string, string][]) =>
      rankable(
        rows.map(([name, time]): LiteralRow => [name, time, 1]),
        'month',
      );

    it('takes the same month as the end, over a later one', () => {
      const ranked = months(['Chad', '2020-03'], ['Chad', '2020-12'], ['Chad', '2021-03']);
      expect(pick(ranked, { before: '2021-03', time: '2020' })?.label).toBe('2020-03');
      expect(pick(ranked, { before: '2021-04', time: '2020' })?.label).toBe('2020-12');
    });

    it('takes the later one when too few have the same month', () => {
      const later = ['Chad', 'Fiji', 'Peru'].map((name): [string, string] => [name, '2020-12']);
      const ranked = months(['Chad', '2020-03'], ...later, ['Chad', '2021-03']);
      expect(pick(ranked, { before: '2021-03', time: '2020' })?.label).toBe('2020-12');
    });
  });

  describe('with older values let in', () => {
    const surveys = rankable([
      ['Chad', '2010', 1],
      ['Fiji', '2012', 1],
      ['Mali', '2014', 1],
      ['Peru', '2017', 1],
      ['World', '2020', 1],
    ]);

    it('counts a value at every time it can still be used, to the last year of its age', () => {
      // The value of 2014 is three years old in 2017, and so half of the four have one then.
      expect(pick(surveys, { maxAgeYears: 3 })).toEqual({
        coverage: { count: 2, isHalf: true, of: 4 },
        label: '2017',
      });
      expect(pick(surveys, { maxAgeYears: 2 })).toEqual({
        coverage: { count: 2, isHalf: true, newer: { count: 1, label: '2017' }, of: 4 },
        label: '2014',
      });
    });

    it('picks a time only when someone in the group has a value of their own then', () => {
      // All four are usable in 2020, but only World was measured that year.
      expect(pick(surveys, { maxAgeYears: 10 })).toEqual({
        coverage: { count: 4, isHalf: true, of: 4 },
        label: '2017',
      });
    });

    it('counts a country once, however many of its values are recent enough', () => {
      const often = rankable([
        ['Chad', '2010', 1],
        ['Chad', '2012', 1],
        ['Chad', '2013', 1],
        ['Fiji', '2014', 1],
        ['Mali', '2015', 1],
        ['Peru', '2016', 1],
      ]);
      expect(pick(often, { before: '2014', maxAgeYears: 5 })).toEqual({
        coverage: { count: 1, isHalf: false, of: 4 },
        label: '2013',
      });
      expect(pick(often, { before: '2015', maxAgeYears: 5 })).toEqual({
        coverage: { count: 2, isHalf: true, of: 4 },
        label: '2014',
      });
    });
  });
});

describe('rankEntities', () => {
  const scores = rankable([
    ['Chad', '2020', 5],
    ['Cuba', '2020', 7],
    ['Fiji', '2020', 7],
    ['Mali', '2020', 9],
    ['Peru', '2019', 8],
    ['Togo', '2020', -1],
    ['World', '2020', 100],
  ]);

  it('puts the highest first, and the rank after a tie skips', () => {
    expect(rank(scores, { time: '2020' })).toEqual({
      eligible: 6,
      ranked: ['1 Mali', '2 Cuba', '2 Fiji', '4 Chad', '5 Togo'],
      withoutChange: undefined,
      withoutValue: ['Peru'],
    });
  });

  it('puts the lowest first, and still lists a tie by name', () => {
    expect(rank(scores, { order: 'lowest', time: '2020' }).ranked).toEqual([
      ...['1 Togo', '2 Chad', '3 Cuba', '3 Fiji', '5 Mali'],
    ]);
  });

  it('shares the first rank and the last', () => {
    const even = rankable([
      ['Chad', '2020', 0],
      ['Fiji', '2020', 0],
      ['Mali', '2020', -3],
      ['Peru', '2020', -3],
      ['Togo', '2020', -3],
    ]);
    expect(rank(even, { time: '2020' }).ranked).toEqual([
      ...['1 Chad', '1 Fiji', '3 Mali', '3 Peru', '3 Togo'],
    ]);
  });

  describe('by change', () => {
    const rows: LiteralRow[] = [
      ['Chad', '2000', 10],
      ['Chad', '2020', 15],
      ['Cuba', '2000', 100],
      ['Cuba', '2020', 90],
      ['Fiji', '2000', 0],
      ['Fiji', '2020', 4],
      ['Mali', '2020', 50],
      ['Peru', '2000', -2],
      ['Peru', '2020', 1],
      ['Togo', '2000', 7],
      ['USSR', '2020', 60],
    ];
    const changing = rankable(rows, 'year', { unit: 'cows' });
    const since = { changeFrom: '2000', time: '2020' };

    it('orders by the difference, and leaves out who has none', () => {
      expect(rank(changing, { ...since, rankBy: 'change' })).toEqual({
        eligible: 6,
        // +5, +4, +3 and -10
        ranked: ['1 Chad', '2 Fiji', '3 Peru', '4 Cuba'],
        withoutChange: ['Mali'],
        withoutValue: ['Togo'],
      });
      expect(rank(changing, { ...since, order: 'lowest', rankBy: 'change' }).ranked).toEqual([
        ...['1 Cuba', '2 Peru', '3 Fiji', '4 Chad'],
      ]);
    });

    it('orders by the percentage, and leaves out a start of zero or less', () => {
      expect(rank(changing, { ...since, rankBy: 'percent_change' })).toEqual({
        eligible: 6,
        // +50% and -10%
        ranked: ['1 Chad', '2 Cuba'],
        withoutChange: ['Fiji', 'Mali', 'Peru'],
        withoutValue: ['Togo'],
      });
    });

    it('leaves out who was as far below zero as it starts above it, before the start or not', () => {
      const early: LiteralRow[] = [
        ['Chad', '1990', -9],
        ['Cuba', '1990', -100],
      ];
      const crossing = rankable([...rows, ...early], 'year', { unit: 'cows' });
      expect(rank(crossing, { ...since, rankBy: 'percent_change' })).toMatchObject({
        ranked: ['1 Chad'],
        withoutChange: ['Cuba', 'Fiji', 'Mali', 'Peru'],
      });
      const score = rankable(rows);
      expect(rank(score, { ...since, rankBy: 'percent_change' })).toMatchObject({
        ranked: [],
        withoutChange: ['Chad', 'Cuba', 'Fiji', 'Mali', 'Peru'],
      });
    });

    it('orders by value just the same when a change is only shown', () => {
      expect(rank(changing, since)).toEqual({
        eligible: 7,
        ranked: ['1 Cuba', '2 USSR', '3 Mali', '4 Chad', '5 Fiji', '6 Peru'],
        withoutChange: ['Mali'],
        withoutValue: ['Togo'],
      });
    });

    it('shares a rank between changes that are equal as decimals', () => {
      const decimals = rankable([
        // In binary, 0.3 - 0.1 and 0.5 - 0.3 differ in the last digit.
        ['Chad', '2000', 0.1],
        ['Chad', '2020', 0.3],
        ['Fiji', '2000', 0.3],
        ['Fiji', '2020', 0.5],
        ['Mali', '2000', 0.1],
        ['Mali', '2020', 0.2],
      ]);
      expect(rank(decimals, { ...since, rankBy: 'change' }).ranked).toEqual([
        ...['1 Chad', '1 Fiji', '3 Mali'],
      ]);
    });
  });

  it('ranks a former state at a time it has a value for, and misses it at no other', () => {
    const cold = rankable([
      ['USSR', '1980', 9],
      ['Chad', '1980', 3],
      ['Chad', '2020', 4],
      ['Peru', '1980', 5],
    ]);
    expect(rank(cold, { time: '1980' })).toMatchObject({
      eligible: 3,
      ranked: ['1 USSR', '2 Peru', '3 Chad'],
      withoutValue: [],
    });
    expect(rank(cold, { time: '2020' })).toMatchObject({
      eligible: 2,
      ranked: ['1 Chad'],
      withoutValue: ['Peru'],
    });
  });

  it('ranks nobody when there is no time to rank at', () => {
    const empty = rankable([['Chad', '2020', null]]);
    expect(rank(empty, {})).toEqual({
      eligible: 1,
      ranked: [],
      withoutChange: undefined,
      withoutValue: ['Chad'],
    });
  });

  describe('with older values let in', () => {
    const old = rankable([
      ['Chad', '2015', 5],
      ['Fiji', '2014', 9],
      ['Mali', '2018', 7],
      ['Mali', '2020', 1],
      ['Peru', '2021', 8],
    ]);
    const values = (question: Question) => {
      const request = requestFor(old, question);
      return rankEntities(old, request).ranked.map(({ entity, start, value }) => [
        ...namesOf(old, [entity]),
        `${value.value} (${value.time})`,
        ...(start ? [`${start.value} (${start.time})`] : []),
      ]);
    };

    it('takes each country’s latest one, up to the full age and none older or newer', () => {
      expect(values({ maxAgeYears: 5, time: '2020' })).toEqual([
        ['Chad', '5 (2015)'],
        ['Mali', '1 (2020)'],
      ]);
      expect(values({ maxAgeYears: 4, time: '2020' })).toEqual([['Mali', '1 (2020)']]);
      expect(values({ maxAgeYears: 6, time: '2020' })[0]).toEqual(['Fiji', '9 (2014)']);
    });

    it('takes an older start for a change too', () => {
      expect(values({ changeFrom: '2019', maxAgeYears: 1, time: '2020' })).toEqual([
        ['Mali', '1 (2020)', '7 (2018)'],
      ]);
      expect(values({ changeFrom: '2019', maxAgeYears: 0, time: '2020' })).toEqual([
        ['Mali', '1 (2020)'],
      ]);
    });

    it('has no change when the start and the end are the same observation', () => {
      const question = { changeFrom: '2016', maxAgeYears: 5, time: '2020' } as const;
      expect(rank(old, { ...question, rankBy: 'change' })).toEqual({
        eligible: 4,
        ranked: [],
        withoutChange: ['Chad', 'Mali'],
        withoutValue: ['Fiji', 'Peru'],
      });
      const chad = measureStanding(old, indexOf(old, 'Chad'), requestFor(old, question));
      expect(chad).toMatchObject({
        change: { percentChangeOmitted: 'single_time' },
        start: { time: '2015' },
        value: { time: '2015' },
      });
      expect(chad.change).not.toHaveProperty('change');
    });
  });
});

describe('a projection that continues an observed column', () => {
  const cows = { title: 'Cows', unit: 'cows' };
  const table = buildTable(
    [
      numberColumn('counted', cows),
      numberColumn('expected__projected', { ...cows, role: 'projection' }),
    ],
    [
      ['Chad', '1990', -3, null],
      ['Chad', '2000', 5, null],
      ['Chad', '2010', 6, 7],
      ['Chad', '2020', null, 9],
      ['Fiji', '2000', 2, null],
      ['Fiji', '2020', null, -4],
      ['Mali', '2010', null, 1],
      ['Mali', '2020', null, 4],
      ['Peru', '1990', 1, null],
      ['Peru', '2010', 3, null],
      ['Peru', '2020', null, 6],
      ['Togo', '2000', 8, null],
    ],
  );
  const ranked = atOwnTimes(table, table.columns[1] as NumberColumn) as RankedColumn;
  const at = (label: string) => table.timeAxis.periods.findIndex((one) => one.label === label);

  it('comes with that column, which is not itself paired with anything', () => {
    expect(ranked.observed?.name).toBe('counted');
    expect(atOwnTimes(table, table.columns[0] as NumberColumn)).not.toHaveProperty('observed');
  });

  it('gives each entity the change that measureChanges gives it, from every start', () => {
    for (const from of ['1990', '2000', '2010']) {
      const times = { end: at('2020') + 1, start: at(from) };
      const entities = [...table.entities.keys()];
      const [changes] = measureChanges(table, [ranked.column], entities, times, {
        startsInObserved: true,
      });
      const request = requestFor(ranked, { changeFrom: from, time: '2020' });
      const standings = entities.map((entity) => measureStanding(ranked, entity, request));
      // Both read one change where the entity has a value at the very time asked for.
      const sameStart = standings.filter(({ change }) => change !== undefined);
      expect(sameStart.length).toBeGreaterThan(1);
      for (const { change, entity, start } of sameStart) {
        const other = changes?.results.find((result) => result.entity === entity);
        expect(other).toMatchObject({
          ...change,
          start: { time: start?.time, value: start?.value },
        });
        expect(other?.start.column).toBe(start?.column);
      }
    }
  });

  it('starts at its own value where both have one, and says so when it does not', () => {
    const start = (name: string, changeFrom: string) =>
      measureStanding(
        ranked,
        indexOf(ranked, name),
        requestFor(ranked, { changeFrom, time: '2020' }),
      ).start;
    expect(start('Chad', '2010')).toEqual({ time: '2010', timeIndex: at('2010'), value: 7 });
    expect(start('Peru', '2010')).toEqual({
      column: 'counted',
      time: '2010',
      timeIndex: at('2010'),
      value: 3,
    });
    expect(start('Togo', '1990')).toBeUndefined();
  });

  it('looks for the nearest start in both columns, and for the nearest value in its own', () => {
    const near = (name: string, question: Question) => {
      const request = requestFor(ranked, question);
      return nearestTimes(ranked, measureStanding(ranked, indexOf(ranked, name), request), request);
    };
    expect(near('Peru', { changeFrom: '2000', time: '2020' })).toEqual({
      nearestAfter: '2010',
      nearestBefore: '1990',
    });
    expect(near('Peru', { changeFrom: '2000', time: '2010' })).toEqual({ nearestAfter: '2020' });
  });
});

describe('an entity without a rank', () => {
  const gaps = rankable([
    ['Chad', '2000', 1],
    ['Chad', '2010', 2],
    ['Chad', '2020', 3],
    ['Mali', '2005', 1],
    ['Mali', '2020', 4],
    ['Mali', '2021', 5],
    ['Peru', '2008', 1],
    ['Peru', '2012', 1],
    ['Peru', '2022', 1],
    ['Togo', '2020', null],
    ['World', '2020', 9],
  ]);
  const request = requestFor(gaps, { changeFrom: '2010', rankBy: 'change', time: '2020' });
  const standing = (name: string) => measureStanding(gaps, indexOf(gaps, name), request);

  it('has one of three reasons', () => {
    expect(whyUnranked(standing('Peru'), request.group)).toBe('no_value');
    expect(whyUnranked(standing('Mali'), request.group)).toBe('no_change');
    expect(whyUnranked(standing('World'), request.group)).toBe('not_in_group');
  });

  it('shows the times nearest to the one it lacks', () => {
    expect(nearestTimes(gaps, standing('Peru'), request)).toEqual({
      nearestAfter: '2022',
      nearestBefore: '2012',
    });
    // It has a value for 2020, so the gap is at 2010.
    expect(nearestTimes(gaps, standing('Mali'), request)).toEqual({
      nearestAfter: '2020',
      nearestBefore: '2005',
    });
  });

  it('shows none when it lacks neither, or has no value at all', () => {
    expect(nearestTimes(gaps, standing('Chad'), request)).toEqual({});
    expect(nearestTimes(gaps, standing('Togo'), request)).toEqual({});
  });

  it('looks past the older values that were let in and did not reach', () => {
    const lenient = requestFor(gaps, { maxAgeYears: 5, time: '2018' });
    const chad = measureStanding(gaps, indexOf(gaps, 'Chad'), lenient);
    expect(chad).not.toHaveProperty('value');
    expect(nearestTimes(gaps, chad, lenient)).toEqual({
      nearestAfter: '2020',
      nearestBefore: '2010',
    });
  });
});

describe('findOutsiders', () => {
  const mixed = rankable([
    ['Chad', '2020', 1],
    ['Peru', '2020', 1],
    ['World', '1990', 1],
    ['Africa', '2020', null],
    ['Scotland', '1990', 1],
    ['Atlantis', '2020', null],
    ['Mali', '2020', 1],
    ['Somaliland', '2020', 1],
  ]);
  const outside = (ask: Ask) => {
    const { aggregates, others } = findOutsiders(mixed, groupFor(mixed, ask));
    return [namesOf(mixed, aggregates), namesOf(mixed, others)];
  };

  it('finds who has a value at any time and is no country', () => {
    expect(outside({})).toEqual([['World'], ['Scotland', 'Somaliland']]);
  });

  it('names only what is in the region when there is one', () => {
    expect(outside({ within: 'South America' })).toEqual([['World'], []]);
    expect(outside({ within: 'Africa' })).toEqual([['World'], ['Somaliland']]);
  });

  it('counts a group that the regions table lacks as an aggregate', () => {
    const grouped = rankable(
      present('Chad', 'Peru', 'Mali', 'World', 'Least developed countries', 'Scotland'),
    );
    for (const within of [undefined, 'Africa']) {
      const { aggregates, others } = findOutsiders(
        grouped,
        groupFor(grouped, within === undefined ? {} : { within }),
      );
      expect(namesOf(grouped, aggregates)).toEqual(['Least developed countries', 'World']);
      expect(namesOf(grouped, others)).toEqual(within === undefined ? ['Scotland'] : []);
    }
  });

  it('leaves out who is ranked', () => {
    expect(outside({ group: 'aggregates' })).toEqual([[], ['Scotland', 'Somaliland']]);
    expect(outside({ group: 'all' })).toEqual([[], []]);
  });

  it('goes by hasAnyValue, which looks only at the times it is given', () => {
    const everyTime = { end: 2, start: 0 };
    expect(hasAnyValue(mixed, indexOf(mixed, 'World'), everyTime)).toBe(true);
    expect(hasAnyValue(mixed, indexOf(mixed, 'World'), { end: 2, start: 1 })).toBe(false);
    expect(hasAnyValue(mixed, indexOf(mixed, 'Africa'), everyTime)).toBe(false);
  });
});

describe('atOwnTimes', () => {
  /** A column and the one that says when its values are from. A blank there is the row's own time. */
  function pinned(unit: string, rows: readonly LiteralRow[], kind: TimeKind) {
    const original = textColumn(`x__original_${unit}`, { role: 'label' });
    const table = buildTable([numberColumn('x', { unit: 'cows' }), original], rows, kind);
    return { column: table.columns[0] as NumberColumn, table };
  }

  it('leaves a column of ordinary values as it is', () => {
    const plain = rankable(present('Chad'));
    expect(atOwnTimes(plain.table, plain.column)).toEqual(plain);
    expect(atOwnTimes(plain.table, plain.column)?.table).toBe(plain.table);
  });

  it('gives each value once, at the time it is from', () => {
    const rows: LiteralRow[] = [
      ['Chad', '2018', 5, '2015'],
      ['Chad', '2019', 5, '2015'],
      ['Peru', '2018', 7, '2016'],
      ['Mali', '2018', null, null],
    ];
    const { column, table } = pinned('year', rows, 'year');
    const own = atOwnTimes(table, column);
    expect(own && tableRows(own.table)).toEqual([
      ['Chad', '2015', 5],
      ['Peru', '2016', 7],
    ]);
    expect(own?.column).toMatchObject({ name: 'x', unit: 'cows' });
    // An entity keeps its index, so what was resolved against one table holds for the other.
    expect(own?.table.entities).toEqual(table.entities);
  });

  it('takes a blank for the row’s own time when both are in one unit', () => {
    const rows: LiteralRow[] = [
      ['Chad', '2018', 5, '2020'],
      ['Chad', '2020', 5, null],
    ];
    const { column, table } = pinned('year', rows, 'year');
    const own = atOwnTimes(table, column);
    expect(own && tableRows(own.table)).toEqual([['Chad', '2020', 5]]);
  });

  it('takes no time from a blank on days when values are from years', () => {
    // Day 2020 of the upstream's count is 2025-08-02, so it blanks the year 2020 there.
    const rows: LiteralRow[] = [
      ['Chad', '2020-01-04', 5, '2020'],
      ['Chad', '2025-08-02', 5, null],
      ['Peru', '2025-08-02', 6, null],
    ];
    const { column, table } = pinned('year', rows, 'day');
    const own = atOwnTimes(table, column);
    expect(own?.table.timeAxis.kind).toBe('year');
    expect(own && tableRows(own.table)).toEqual([['Chad', '2020', 5]]);
  });

  it.each([
    ['a unit it does not know', 'season', '2020'],
    ['a time in another spelling than its unit', 'year', '2020-05'],
  ])('gives up on %s', (_, unit, label) => {
    const { column, table } = pinned(unit, [['Chad', '2020-01-04', 5, label]], 'day');
    expect(atOwnTimes(table, column)).toBeUndefined();
  });
});
