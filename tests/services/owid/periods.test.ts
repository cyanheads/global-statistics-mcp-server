/**
 * @fileoverview Tests for period parsing, calendar arithmetic and time windows. Expected day numbers
 * and ISO weeks are calendar facts, checked against published tables and not against the module.
 * @module tests/services/owid/periods.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  atSamePartOfYear,
  countBegun,
  coveredPeriods,
  formatDay,
  indexesInWindow,
  type ParsedPeriod,
  type Period,
  parseDay,
  parsePeriod,
  periodOfDay,
  readAxisLabel,
  readTime,
  readTimeRange,
  TIME_PATTERN,
  type TimeAxis,
  type TimeKind,
  timeKindFromHeader,
  yearsBefore,
} from '@/services/owid/periods.js';

const KINDS: readonly TimeKind[] = ['year', 'decade', 'quarter', 'month', 'week', 'day'];

/** Days from 1970-01-01 as the runtime's own calendar counts them; good for years 100 to 9999. */
const utcDay = (year: number, month: number, day: number): number =>
  Date.UTC(year, month - 1, day) / 86_400_000;

/** A period the test knows is valid. */
function period(text: string): ParsedPeriod {
  const parsed = parsePeriod(text);
  if (!parsed) throw new Error(`${text} should be a period`);
  return parsed;
}

const axis = (kind: TimeKind, labels: readonly string[]): TimeAxis => ({
  kind,
  periods: labels.map((label) => {
    const read = readAxisLabel(label, kind);
    if (!read) throw new Error(`${label} should be a ${kind}`);
    return read;
  }),
});

/** The labels a window selects from an axis. */
function selected(timeAxis: TimeAxis, range: { from?: string; to?: string }): string[] {
  const result = readTimeRange(range, timeAxis.kind);
  if (!result.ok) throw new Error(`Unusable range: ${result.problem.kind}`);
  const { start, end } = indexesInWindow(timeAxis, result.window);
  return timeAxis.periods.slice(start, end).map(({ label }) => label);
}

describe('timeKindFromHeader', () => {
  it.each([
    ['year', 'year'],
    ['Year', 'year'],
    ['Day', 'day'],
    ['week', 'week'],
    ['Month', 'month'],
    ['quarter', 'quarter'],
    ['decade', 'decade'],
  ])('reads the header %s', (header, kind) => {
    expect(timeKindFromHeader(header)).toBe(kind);
  });

  it.each(['date', 'years', '', 'constructor', '__proto__'])('does not know %j', (header) => {
    expect(timeKindFromHeader(header)).toBeUndefined();
  });
});

describe('parsePeriod', () => {
  it.each([
    ['2023', 'year', utcDay(2023, 1, 1), utcDay(2023, 12, 31)],
    ['2014-Q2', 'quarter', utcDay(2014, 4, 1), utcDay(2014, 6, 30)],
    ['2014-Q4', 'quarter', utcDay(2014, 10, 1), utcDay(2014, 12, 31)],
    ['2019-01', 'month', utcDay(2019, 1, 1), utcDay(2019, 1, 31)],
    ['2019-02', 'month', utcDay(2019, 2, 1), utcDay(2019, 2, 28)],
    ['2020-02', 'month', utcDay(2020, 2, 1), utcDay(2020, 2, 29)],
    ['2020-01-09', 'day', utcDay(2020, 1, 9), utcDay(2020, 1, 9)],
    ['1970-01-01', 'day', 0, 0],
  ])('reads %s as a %s', (text, kind, startDay, endDay) => {
    expect(parsePeriod(text)).toMatchObject({ endDay, kind, label: text, startDay });
  });

  it.each([
    // ISO 8601: week 1 holds 4 January, so weeks at a year's edge belong to the other year.
    ['2009-W40', '2009-09-28', '2009-10-04'],
    ['2020-W01', '2019-12-30', '2020-01-05'],
    ['2020-W53', '2020-12-28', '2021-01-03'],
    ['2021-W01', '2021-01-04', '2021-01-10'],
    ['2015-W53', '2015-12-28', '2016-01-03'],
    ['2025-W01', '2024-12-30', '2025-01-05'],
    ['2022-W52', '2022-12-26', '2023-01-01'],
  ])('reads %s as Monday %s to Sunday %s', (text, monday, sunday) => {
    const week = period(text);
    expect(week.kind).toBe('week');
    expect([formatDay(week.startDay), formatDay(week.endDay)]).toEqual([monday, sunday]);
  });

  it.each([
    '2021-W53', // 2021 has 52 weeks
    '2024-W53',
    '2020-W00',
    '2020-W54',
    '2023-02-29',
    '1900-02-29', // divisible by 100 and not by 400
    '2023-02-30',
    '2023-04-31',
    '2023-00',
    '2023-13',
    '2023-01-00',
    '2023-01-32',
  ])('rejects %s, which is not on the calendar', (text) => {
    expect(parsePeriod(text)).toBeUndefined();
  });

  it.each(['2000-02-29', '2024-02-29', '1600-02-29'])('accepts the leap day %s', (text) => {
    expect(parsePeriod(text)?.kind).toBe('day');
  });

  it.each([
    '',
    ' 2020',
    '2020 ',
    '2020/01',
    '2020-1',
    '2020-Q5',
    '1234567',
    '+2020',
    '20-20-20-20',
  ])('rejects the malformed %j', (text) => {
    expect(parsePeriod(text)).toBeUndefined();
  });

  it('counts years before 1 without a gap at zero', () => {
    // Astronomical numbering, which the upstream uses: year 0 exists and is a leap year.
    expect(period('0').startDay - period('-1').endDay).toBe(1);
    expect(period('1').startDay - period('0').endDay).toBe(1);
    expect(period('0').endDay - period('0').startDay + 1).toBe(366);
    expect(period('-1').endDay - period('-1').startDay + 1).toBe(365);
    expect(period('-4').endDay - period('-4').startDay + 1).toBe(366);
    expect(period('1').startDay).toBe(-719_162);
  });

  it('reads the oldest year in the population data', () => {
    const oldest = period('-10000');
    expect(oldest).toMatchObject({ kind: 'year', label: '-10000' });
    // 12,000 years before 2000, and the calendar repeats every 400 years, or 146,097 days.
    expect(oldest.startDay).toBe(utcDay(2000, 1, 1) - 30 * 146_097);
    expect(periodOfDay(oldest.endDay, 'year').label).toBe('-10000');
  });

  it('keeps the spelling it was given', () => {
    expect(period('0800').label).toBe('0800');
    expect(period('0800').startDay).toBe(period('800').startDay);
  });

  it('agrees with the runtime calendar on every date, before year 1 included', async () => {
    const days = fc.integer({ min: period('-99999').startDay, max: period('99999').endDay });
    await fc.assert(
      fc.property(days, (day) => {
        const date = new Date(day * 86_400_000);
        const year = date.getUTCFullYear();
        const digits = String(Math.abs(year)).padStart(4, '0');
        const text = `${year < 0 ? '-' : ''}${digits}-${date.toISOString().slice(-19, -14)}`;
        expect(formatDay(day)).toBe(text);
        expect(parseDay(text)).toBe(day);
      }),
    );
  });
});

describe('periodOfDay', () => {
  it.each([
    ['year', '2020'],
    ['decade', '2020'],
    ['quarter', '2020-Q1'],
    ['month', '2020-01'],
    ['week', '2020-W04'],
    ['day', '2020-01-21'],
  ] as const)('spells 2020-01-21 as a %s the way the CSV does', (kind, label) => {
    expect(periodOfDay(utcDay(2020, 1, 21), kind).label).toBe(label);
  });

  it.each([
    ['2021-01-03', '2020-W53'],
    ['2021-01-04', '2021-W01'],
    ['2019-12-30', '2020-W01'],
    ['2023-01-01', '2022-W52'],
    ['1970-01-01', '1970-W01'],
    ['1969-12-28', '1969-W52'],
  ])('puts %s in %s', (date, week) => {
    expect(periodOfDay(parseDay(date) as number, 'week').label).toBe(week);
  });

  it.each([
    ['0800-06-01', '800', '0800-06'],
    ['0001-01-01', '1', '0001-01'],
    ['-0050-12-31', '-50', '-0050-12'],
    ['-10000-01-01', '-10000', '-10000-01'],
  ])('pads the year of %s in a month and not on its own', (date, year, month) => {
    // The population chart writes year 1 as `1`, and ISO dates have four digits at least.
    const day = parseDay(date) as number;
    expect(periodOfDay(day, 'year').label).toBe(year);
    expect(periodOfDay(day, 'month').label).toBe(month);
  });

  it('floors decades, before year 0 too', () => {
    expect(periodOfDay(period('1999').startDay, 'decade').label).toBe('1990');
    expect(periodOfDay(period('-1').startDay, 'decade').label).toBe('-10');
    expect(periodOfDay(period('-10').startDay, 'decade').label).toBe('-10');
  });

  it('gives every kind a period that holds the day and reads back as itself', async () => {
    const days = fc.integer({ min: period('-99999').startDay, max: period('99999').endDay });
    await fc.assert(
      fc.property(days, fc.constantFrom(...KINDS), (day, kind) => {
        const holder = periodOfDay(day, kind);
        expect(holder.startDay).toBeLessThanOrEqual(day);
        expect(holder.endDay).toBeGreaterThanOrEqual(day);
        expect(readAxisLabel(holder.label, kind)).toMatchObject({
          anchorDay: holder.anchorDay,
          endDay: holder.endDay,
          label: holder.label,
          startDay: holder.startDay,
        });
      }),
    );
  });

  it('leaves no gap between a period and the next', async () => {
    const days = fc.integer({ min: period('-12000').startDay, max: period('3000').endDay });
    await fc.assert(
      fc.property(days, fc.constantFrom(...KINDS), (day, kind) => {
        const current = periodOfDay(day, kind);
        expect(periodOfDay(current.endDay + 1, kind).startDay).toBe(current.endDay + 1);
      }),
    );
  });
});

describe('readAxisLabel', () => {
  it.each([
    ['-10000', 'year'],
    ['2014-Q2', 'quarter'],
    ['2019-01', 'month'],
    ['2009-W40', 'week'],
    ['2020-01-09', 'day'],
  ] as const)('reads %s in a %s column', (label, kind) => {
    expect(readAxisLabel(label, kind)?.label).toBe(label);
  });

  it('rejects a value of another kind than the header names', () => {
    expect(readAxisLabel('2020-01', 'year')).toBeUndefined();
    expect(readAxisLabel('2020', 'day')).toBeUndefined();
    expect(readAxisLabel('2020-Q1', 'month')).toBeUndefined();
    expect(readAxisLabel('1990-01', 'decade')).toBeUndefined();
  });

  it('gives a decade ten years', () => {
    expect(readAxisLabel('1990', 'decade')).toMatchObject({
      endDay: utcDay(1999, 12, 31),
      label: '1990',
      startDay: utcDay(1990, 1, 1),
    });
  });
});

describe('coveredPeriods', () => {
  const covered = (text: string, kind: TimeKind) => {
    const { from, to } = coveredPeriods(period(text), kind);
    return [from.label, to.label];
  };

  it.each([
    ['2020', 'month', ['2020-01', '2020-12']],
    ['2020', 'quarter', ['2020-Q1', '2020-Q4']],
    ['2020', 'day', ['2020-01-01', '2020-12-31']],
    ['2022-05-10', 'month', ['2022-05', '2022-05']],
    ['2022-05-10', 'year', ['2022', '2022']],
    ['2022', 'year', ['2022', '2022']],
  ] as const)('%s covers these periods of a %s dataset', (text, kind, labels) => {
    expect(covered(text, kind)).toEqual(labels);
  });

  it('gives a year the ISO weeks whose Thursday is in it', () => {
    expect(covered('2020', 'week')).toEqual(['2020-W01', '2020-W53']);
    expect(covered('2021', 'week')).toEqual(['2021-W01', '2021-W52']);
    // 2023-01-01 is the Sunday of 2022-W52, so 2023 starts with W01 all the same.
    expect(covered('2023', 'week')).toEqual(['2023-W01', '2023-W52']);
  });

  it('puts a day at a year edge in its own ISO week', () => {
    expect(covered('2021-01-01', 'week')).toEqual(['2020-W53', '2020-W53']);
  });
});

describe('readTime', () => {
  it.each([
    ['2023-02-30', 'day', 'impossible_date'],
    ['2021-W53', 'week', 'impossible_date'],
    ['last year', 'year', 'malformed'],
    ['', 'year', 'malformed'],
  ] as const)('explains why %j is unusable', (input, kind, problem) => {
    expect(readTime(input, kind)).toEqual({ ok: false, problem: { input, kind: problem } });
  });

  it.each([
    ['2020-03', 'year', 'month'],
    ['2020-03-01', 'week', 'day'],
    ['2020-Q1', 'decade', 'quarter'],
    ['2020-W10', 'month', 'week'],
  ] as const)('rejects %s as finer than a %s dataset', (input, kind, inputKind) => {
    expect(readTime(input, kind)).toEqual({
      ok: false,
      problem: { input, inputKind, kind: 'finer_than_dataset' },
    });
  });

  it('takes a year in a decade dataset, where decades are spelled as years', () => {
    expect(readTime('1995', 'decade')).toMatchObject({ ok: true, period: { label: '1995' } });
  });
});

describe('TIME_PATTERN', () => {
  it('is the pattern the design advertises', () => {
    expect(TIME_PATTERN.source).toBe(String.raw`^-?\d{1,6}(-(\d{2}(-\d{2})?|Q[1-4]|W\d{2}))?$`);
  });
});

describe('readTimeRange with indexesInWindow', () => {
  const days = axis('day', ['2019-12-31', '2020-01-01', '2020-12-31', '2021-01-01']);
  const years = axis('year', ['-10000', '-1', '0', '1', '1990', '2000', '2023']);
  const weeks = axis('week', ['2020-W01', '2020-W52', '2020-W53', '2021-W01']);
  const decades = axis('decade', ['1980', '1990', '2000']);

  it('runs a coarse end through the last day of its period', () => {
    expect(selected(days, { to: '2020' })).toEqual(['2019-12-31', '2020-01-01', '2020-12-31']);
    expect(selected(days, { from: '2020', to: '2020' })).toEqual(['2020-01-01', '2020-12-31']);
    expect(selected(days, { from: '2020-Q4' })).toEqual(['2020-12-31', '2021-01-01']);
  });

  it('leaves an omitted side open', () => {
    expect(selected(years, {})).toHaveLength(7);
    expect(selected(years, { from: '2000' })).toEqual(['2000', '2023']);
    expect(selected(years, { to: '-1' })).toEqual(['-10000', '-1']);
  });

  it('selects negative years in order', () => {
    expect(selected(years, { from: '-5000', to: '1' })).toEqual(['-1', '0', '1']);
  });

  it('gives a week to the year that holds its Thursday', () => {
    // 2020-W01 starts in 2019 and 2020-W53 ends in 2021; both Thursdays are in 2020.
    expect(selected(weeks, { from: '2020', to: '2020' })).toEqual([
      '2020-W01',
      '2020-W52',
      '2020-W53',
    ]);
    expect(selected(weeks, { from: '2021' })).toEqual(['2021-W01']);
    expect(selected(weeks, { to: '2019' })).toEqual([]);
  });

  it('gives a week to the month that holds its Thursday', () => {
    expect(selected(weeks, { from: '2020-12', to: '2020-12' })).toEqual(['2020-W52', '2020-W53']);
  });

  it('selects a decade by its first year only', () => {
    expect(selected(decades, { from: '1990', to: '1990' })).toEqual(['1990']);
    expect(selected(decades, { from: '1995', to: '1995' })).toEqual([]);
  });

  it('puts an empty window between its nearest neighbours', () => {
    const result = readTimeRange({ from: '1995', to: '1996' }, 'year');
    expect(result.ok && indexesInWindow(years, result.window)).toEqual({ end: 5, start: 5 });
    expect(years.periods[4]?.label).toBe('1990');
    expect(years.periods[5]?.label).toBe('2000');
  });

  it('reports a start after the end with both as written', () => {
    expect(readTimeRange({ from: '2021', to: '2020-06' }, 'day')).toEqual({
      ok: false,
      problem: { from: '2021', kind: 'reversed', to: '2020-06' },
    });
  });

  it('accepts a start inside a coarser end', () => {
    expect(selected(days, { from: '2020-06', to: '2020' })).toEqual(['2020-12-31']);
  });

  it('reports the start before the end when both are unusable', () => {
    expect(readTimeRange({ from: '2020-13', to: 'x' }, 'day')).toMatchObject({
      problem: { input: '2020-13', kind: 'impossible_date' },
    });
    expect(readTimeRange({ from: '2020', to: 'x' }, 'day')).toMatchObject({
      problem: { input: 'x', kind: 'malformed' },
    });
  });
});

describe('yearsBefore', () => {
  it.each([
    ['2025-01-01', 5, '2020-01-01'],
    ['2020-03-01', 1, '2019-03-01'],
    ['2021-12-31', 0, '2021-12-31'],
    ['2000-06-15', 100, '1900-06-15'],
  ])('gives the date of %s, %i years earlier', (day, count, expected) => {
    expect(formatDay(yearsBefore(parseDay(day) as number, count))).toBe(expected);
  });

  it.each([
    ['2024-02-29', 1, '2023-02-28'],
    ['2024-02-29', 4, '2020-02-29'],
    // 1900 was no leap year, and 2000 was one.
    ['2000-02-29', 100, '1900-02-28'],
    ['2023-02-28', 3, '2020-02-28'],
  ])('keeps the leap day only where there is one: %s, %i years earlier', (day, count, expected) => {
    expect(formatDay(yearsBefore(parseDay(day) as number, count))).toBe(expected);
  });

  it('counts through the year 0', () => {
    expect(formatDay(yearsBefore(parseDay('0002-07-04') as number, 2))).toBe('0000-07-04');
    expect(formatDay(yearsBefore(parseDay('0002-07-04') as number, 5))).toBe('-0003-07-04');
  });

  it('gives the day number that the runtime’s calendar gives', () => {
    expect(yearsBefore(utcDay(2026, 12, 22), 27)).toBe(utcDay(1999, 12, 22));
  });
});

describe('atSamePartOfYear', () => {
  it.each([
    ['2015-01', '2026-06', '2015-06'],
    ['-0044-Q1', '2026-Q3', '-0044-Q3'],
    ['2021-W02', '2020-W53', undefined],
    ['2021-03-01', '2020-02-29', undefined],
    ['1990', '2020', '1990'],
  ])('puts %s at the point of the year of %s', (label, other, expected) => {
    expect(atSamePartOfYear(label, other)).toBe(expected);
  });
});

describe('countBegun', () => {
  it.each<[TimeKind, string[], number]>([
    ['year', ['2025', '2026', '2027'], 2],
    ['decade', ['2010', '2020', '2030'], 2],
    ['quarter', ['2026-Q4', '2027-Q1'], 1],
    ['month', ['2026-12', '2027-01'], 1],
    // The week of 2026-12-22 began on the Monday before.
    ['week', ['2026-W51', '2026-W52', '2026-W53'], 2],
    ['day', ['2026-12-21', '2026-12-22', '2026-12-23'], 2],
    ['year', ['2050', '2100'], 0],
    ['year', ['1990'], 1],
    ['year', [], 0],
  ])('counts each %s of %j that has begun, even if it is not over', (kind, labels, expected) => {
    const periods = labels.map((label) => readAxisLabel(label, kind) as Period);
    expect(countBegun({ kind, periods }, '2026-12-22T23:59:59.999Z')).toBe(expected);
  });
});
